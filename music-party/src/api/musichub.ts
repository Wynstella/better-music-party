import {syncToday} from '../components/today';
import * as sr from "@microsoft/signalr";
import { Music as MusicMetadata } from './api';
export class Connection {
  private _conn: sr.HubConnection;
  private _historyRevision = -1;
  private _queueState?: QueueState;
  private _latestQueueRevision = -1;
  private _queueEpoch = 0;
  private _queueSync?: Promise<void>;
  private _queueRetry?: ReturnType<typeof setTimeout>;
  private _pendingOrders = 0;
  private _orderTail = Promise.resolve();
  constructor(
    url: string,
    setNowPlaying: (
      music: Music,
      enqueuerName: string,
      playedTime: number,
      likeCount: number,
      hasLiked: boolean,
      paused?: boolean
    ) => void,
    musicCut: (operatorName: string, music: Music) => void,
    onlineUserLogin: (id: string, name: string) => void,
    onlineUserLogout: (id: string) => void,
    onlineUserRename: (id: string, newName: string) => void,
    roomEvents: (events: RoomEvent[], live?: true) => void,
    globalMessage: (content: string) => void,
    abort: (msg: string) => void,
    currentSongLiked: (songId: string, count: number, playbackId: string, userId: string) => void,
    playbackPosition: (playbackId: string, seconds: number, startAt?: string) => void,
    connectionState: (connected: boolean) => void,
    playbackStopped: (playbackId?: string) => void,
    queueChanged: (queue: MusicOrderAction[]) => void,
    historyChanged: (history: PlayedSong[]) => void,
    roomPlaybackState: (paused: boolean, position: number, playbackId?: string, startAt?: string) => void,
    roomOwnerChanged: (isOwner: boolean) => void,
    preparedPlaybackChanged: (prepared: PreparedPlayback | null) => void
  ) {
    // HTTP tunnels such as SakuraFrp may not pass WebSocket upgrade requests.
    // Long Polling keeps the room usable through those tunnels as well.
    this._conn = new sr.HubConnectionBuilder()
      .withUrl(url, { transport: sr.HttpTransportType.LongPolling })
      // A suspended tab can miss every early attempt. Keep a low-frequency
      // retry until the room is reachable again or the page calls stop().
      .withAutomaticReconnect({
        nextRetryDelayInMilliseconds: ({ previousRetryCount }) =>
          [0, 2000, 5000, 10000][previousRetryCount] ?? 30000,
      })
      .build();
    this._conn.on("SetNowPlaying", setNowPlaying);
    this._conn.on('RoomPlaybackState', roomPlaybackState);
    this._conn.on('DownloadProgress', item => window.dispatchEvent(new CustomEvent('party-download', {detail:item})));
    this._conn.on('RoomOwnerChanged' , roomOwnerChanged);
    let preparationRevision = 0;
    this._conn.on('PrepareNextPlayback', (prepared: PreparedPlayback | null) => {
      preparationRevision++;
      preparedPlaybackChanged(prepared);
    });
    this.syncPreparedPlayback = async () => {
      const revision = preparationRevision;
      const prepared = await this._conn.invoke<PreparedPlayback | null>('GetPreparedPlayback');
      if (revision === preparationRevision) preparedPlaybackChanged(prepared);
    };
    this.refreshRoomPermissions = async () => roomOwnerChanged(await this._conn.invoke<boolean>('GetRoomPermissions'));
    const applyHistory = (state: PlaybackHistoryState) => {
      if (state.revision < this._historyRevision) return;
      this._historyRevision = state.revision;
      historyChanged(state.entries);
    };
    this._conn.on('PlaybackHistoryChanged', applyHistory);
    this.syncPlaybackHistory = async () => applyHistory(await this._conn.invoke('GetPlaybackHistory'));
    const applyQueue = (state: QueueState) => {
      if (state.revision <= (this._queueState?.revision ?? -1)) return;
      this._queueState = state;
      this._latestQueueRevision = Math.max(this._latestQueueRevision, state.revision);
      queueChanged(state.entries);
    };
    this._conn.on('TodayOrders', syncToday);
    this._conn.on('QueueChanged', applyQueue);
    this._conn.on('QueueDelta', (delta: QueueDelta) => {
      const current = this._queueState;
      if (delta.revision <= (current?.revision ?? -1)) return;
      this._latestQueueRevision = Math.max(this._latestQueueRevision, delta.revision);
      const next = current && applyQueueDelta(current, delta);
      if (next) applyQueue(next);
      else this.scheduleQueueRecovery(0);
    });
    this.syncQueue = () => {
      if (this._queueSync) return this._queueSync;
      const epoch = this._queueEpoch;
      const sync = this._conn.invoke<QueueState>('GetQueueState').then(state => {
        if (epoch === this._queueEpoch) applyQueue(state);
      }).finally(() => {
        if (epoch !== this._queueEpoch) return;
        this._queueSync = undefined;
        this.scheduleQueueRecovery();
      });
      this._queueSync = sync;
      return sync;
    };
    this._conn.on("MusicCut", musicCut);
    this._conn.on("OnlineUserLogin", onlineUserLogin);
    this._conn.on("OnlineUserLogout", onlineUserLogout);
    this._conn.on("OnlineUserRename", onlineUserRename);
    this._conn.on('StudioChanged',()=>window.dispatchEvent(new Event('mp-options')));
    this._conn.on('RoomRemoved',()=>{void this._conn.stop();window.dispatchEvent(new Event('mp-removed'));});
    this._conn.on('RoomEvent', (event: RoomEvent) => roomEvents([event], true));
    this._conn.on('RoomEvents', (events: RoomEvent[]) => roomEvents(events));
    this.syncRoomEvents = async () => roomEvents(await this._conn.invoke('GetRoomEvents'));
    this._conn.on("GlobalMessage", globalMessage);
    this._conn.on("Abort", abort);
    this._conn.on("CurrentSongLiked", currentSongLiked);
    this._conn.on("PlaybackPosition", playbackPosition);
    this._conn.on("PlaybackStopped", playbackStopped);
    this._conn.onreconnecting(() => {
      this.resetQueue();
      preparationRevision++;
      preparedPlaybackChanged(null);
      connectionState(false);
    });
    this._conn.onreconnected(() => {
      if (this.closed) return;
      this._historyRevision = -1;
      connectionState(true);
      this.resync();
    });
    this._conn.onclose(() => {
      this.resetQueue();
      connectionState(false);
      if (!this.closed) void this.start().then(() => {
        if (this.closed) return;
        this._historyRevision = -1;
        connectionState(true);
        this.resync();
      }).catch(() => undefined);
    });
  }
  private closed = false;
  private connecting?: Promise<void>;
  private wakeRetry?: () => void;
  private lastSync = 0;
  private hiddenAt = 0;
  private syncRequests() {
    void this._conn.invoke('GetTodayOrders').then(syncToday).catch(()=>{});
  }
  private resync() {
    this.syncRequests();
    this.lastSync = Date.now();
    void Promise.allSettled([this.requestSetNowPlaying(),this.syncQueue(),this.syncRoomEvents(),
      this.syncPlaybackHistory(),this.syncPreparedPlayback(),this.refreshRoomPermissions()]);
  }
  private wake = (event:Event) => {
    if (this.closed) return;
    const now = Date.now();
    if (event.type === 'visibilitychange' && document.hidden) { this.hiddenAt = now; return; }
    this.wakeRetry?.();
    if (event.type === 'visibilitychange' && now-this.hiddenAt < 15000) return;
    if (event.type === 'pageshow' && !(event as PageTransitionEvent).persisted) return;
    if (this._conn.state === sr.HubConnectionState.Connected && now-this.lastSync > 3000) this.resync();
  };
  public syncQueue: () => Promise<void>;
  public syncRoomEvents: () => Promise<void>;
  public syncPlaybackHistory: () => Promise<void>;
  public syncPreparedPlayback: () => Promise<void>;
  public refreshRoomPermissions: () => Promise<void>;
  private resetQueue() {
    this._queueEpoch++;
    this._queueState = undefined;
    this._latestQueueRevision = -1;
    this._queueSync = undefined;
    clearTimeout(this._queueRetry);
    this._queueRetry = undefined;
  }
  private scheduleQueueRecovery(delay = 1000) {
    if (this._queueRetry !== undefined || this._queueSync
      || this._latestQueueRevision <= (this._queueState?.revision ?? -1)
      || this._conn.state !== sr.HubConnectionState.Connected) return;
    this._queueRetry = setTimeout(() => {
      this._queueRetry = undefined;
      if (this._latestQueueRevision > (this._queueState?.revision ?? -1)) void this.syncQueue().catch(() => undefined);
    }, delay);
  }
  public async toggleRoomPlayback(): Promise<{ paused: boolean; position: number }> {
    return await this._conn.invoke('ToggleRoomPlayback');
  }
  public start(): Promise<void> {
    if (this.connecting) return this.connecting;
    this.closed = false;
    if (typeof window !== 'undefined') {
      window.addEventListener('online',this.wake);
      window.addEventListener('pageshow',this.wake);
      document.addEventListener('visibilitychange',this.wake);
    }
    this.connecting = this.open().finally(()=>{ this.connecting = undefined; });
    return this.connecting;
  }
  private async open() {
    let attempt = 0;
    while (!this.closed && this._conn.state === sr.HubConnectionState.Disconnected) {
      try { await this._conn.start(); this.syncRequests(); return; }
      catch {
        if (this.closed) break;
        const delay = Math.min(30000,1000 * 2 ** Math.min(attempt++,5)) * (.5 + Math.random()*.5);
        await new Promise<void>(resolve => {
          const finish = () => { clearTimeout(timer); this.wakeRetry = undefined; resolve(); };
          const timer = setTimeout(finish,delay);
          this.wakeRetry = finish;
        });
      }
    }
  }
  public stop(): Promise<void> {
    this.closed = true;
    this.wakeRetry?.();
    this.resetQueue();
    if (typeof window !== 'undefined') {
      window.removeEventListener('online',this.wake);
      window.removeEventListener('pageshow',this.wake);
      document.removeEventListener('visibilitychange',this.wake);
    }
    return this._conn.stop();
  }
  public enqueueMusic(id: string, apiName: string): Promise<void> {
    if (this._pendingOrders >= 100) return Promise.reject(new QueueOrderError('已提交 100 首点歌请求，请等待处理。'));
    const epoch = this._queueEpoch;
    this._pendingOrders++;
    const order = this._orderTail.then(async () => {
      if (epoch !== this._queueEpoch || this._conn.state !== sr.HubConnectionState.Connected)
        throw new QueueOrderError('房间连接已中断，请重试。');
      try { await this._conn.invoke("EnqueueMusic", id, apiName); }
      catch (error) {
        const message = error instanceof Error && error.message.split('HubException: ').pop();
        if (message && /^(待播队列已满（\d+ 首）。|正在处理其他点歌请求，请稍后重试。|点歌请求过多，请稍后重试。|获取歌曲信息超时，请重试。|无法获取歌曲信息，请重试。|歌曲编号无效。|该音乐平台暂不可用。)$/.test(message))
          throw new QueueOrderError(message);
        throw error;
      }
    }).finally(() => { this._pendingOrders--; });
    this._orderTail = order.catch(() => undefined);
    return order;
  }
  public async requestSetNowPlaying(): Promise<void> {
    const epoch = this._queueEpoch;
    const revision = await this._conn.invoke<number | undefined>("RequestSetNowPlaying");
    if (epoch !== this._queueEpoch || typeof revision !== 'number') return;
    this._latestQueueRevision = Math.max(this._latestQueueRevision, revision);
    this.scheduleQueueRecovery(0);
  }
  public async getMusicQueue(): Promise<MusicOrderAction[]> {
    return await this._conn.invoke("GetMusicQueue");
  }
  public async nextSong(): Promise<void> {
    await this._conn.invoke("NextSong");
  }
  public async likeCurrentSong(playbackId: string): Promise<number> {
    return await this._conn.invoke("LikeCurrentSong", playbackId);
  }
  public samplePlayback(id: string, offset: number | null, rtt: number | null, peers: boolean) {
    return this._conn.invoke<import('../utils/precision').ClockReply | null>('SamplePlayback', id, offset, rtt, peers);
  }
  public async seekTo(playbackId: string, seconds: number): Promise<void> {
    await this._conn.invoke("SeekTo", playbackId, seconds);
  }
  public async topSong(actionId: string): Promise<void> {
    await this._conn.invoke("TopSong", actionId);
  }
  public async removeQueuedSong(actionId: string): Promise<boolean> {
    return await this._conn.invoke('RemoveQueuedSong', actionId);
  }
  public moveQueuedSong(actionId: string, targetActionId: string, after: boolean): Promise<boolean> {
    return this._conn.invoke('MoveQueuedSong', actionId, targetActionId, after);
  }
  public async rename(newName: string): Promise<void> {
    await this._conn.invoke("Rename", newName);
  }
  public async reportListening(playbackId: string | null, position: number): Promise<void> {
    if (this._conn.state === sr.HubConnectionState.Connected)
      await this._conn.send('ReportListening', playbackId, position);
  }
  public preparedForOverlap(id:string|null) {
    if(this._conn.state===sr.HubConnectionState.Connected)
      void this._conn.send('PreparedForOverlap',id).catch(()=>undefined);
  }
  public async getOnlineUsers(): Promise<RoomMember[]> {
    return await this._conn.invoke("GetOnlineUsers");
  }
  public react(id:string){return this._conn.invoke("ReactChat",id)}
  public async chatSay(content: string): Promise<void> {
    await this._conn.invoke("ChatSay", content);
  }
}
export interface Music extends MusicMetadata {
  playbackId?: string;
  url: string;
  lyrics?: string;
  romanLyrics?: string;
  overlapSeconds?: number;
  wordLyrics?: string;
  translatedLyrics?: string;
  serviceName?: string;
  length?: number;
}
export interface QueueState { revision: number; entries: MusicOrderAction[]; }
export type QueueDelta =
  | { revision: number; kind: 'append'; actionId: string; entry: MusicOrderAction }
  | { revision: number; kind: 'remove' | 'moveToFront'; actionId: string }
  | { revision: number; kind: 'move'; actionId: string; targetActionId: string; after: boolean };

export function applyQueueDelta(current: QueueState, delta: QueueDelta): QueueState | undefined {
  if (delta.revision !== current.revision + 1) return undefined;
  const index = current.entries.findIndex(entry => entry.actionId === delta.actionId);
  if (delta.kind === 'append') {
    if (index >= 0 || delta.entry?.actionId !== delta.actionId) return undefined;
    return { revision: delta.revision, entries: [...current.entries, delta.entry] };
  }
  if (index < 0) return undefined;
  const entries = current.entries.slice();
  const [entry] = entries.splice(index, 1);
  if (delta.kind === 'moveToFront') entries.unshift(entry);
  else if (delta.kind === 'move') {
    const target = entries.findIndex(candidate => candidate.actionId === delta.targetActionId);
    if (target < 0 || typeof delta.after !== 'boolean') return undefined;
    entries.splice(target + Number(delta.after), 0, entry);
  } else if (delta.kind !== 'remove') return undefined;
  return { revision: delta.revision, entries };
}

export class QueueOrderError extends Error {}
export type PreparedPlayback = {
  actionId: string; currentPlaybackId: string; playbackId: string; id: string; serviceName: string; url: string;
};
export interface PlayedSong { playbackId: string; music: MusicMetadata; serviceName: string; enqueuerName: string; playedAt: string; }
export interface PlaybackHistoryState { revision: number; entries: PlayedSong[]; }
export type RoomMember = { id: string; name: string; listeningSeconds?: number; sessionIds?: string[] };

export interface RoomEvent {
  reactions?:number;
  id: string; sequence: number; kind: 'chat' | 'join' | 'like' | 'favorite' | 'order';
  userId: string; name: string; sentAt: string; content?: string; songId?: string; songName?: string;
  songCoverUrl?: string; songArtists?: string[];
}

export interface MusicOrderAction {
  enqueuerId?:string;
  actionId: string;
  music: Music;
  enqueuerName: string;
}
