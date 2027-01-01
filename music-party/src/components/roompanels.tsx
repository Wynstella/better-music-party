import {RequestText} from './today';
import {openSong} from './studio';
import { ArrowForwardIcon } from '@chakra-ui/icons';
import { Avatar, AvatarBadge, Box, Button, Flex, IconButton, Input, Stack, TabPanel, TabPanels, Tabs, Text, Tooltip } from '@chakra-ui/react';
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { Music, MusicOrderAction, PlayedSong, RoomEvent, RoomMember } from '../api/musichub';
import { MusicQueue } from './musicqueue';
import { PlaybackHistory } from './playbackhistory';
import { OpenCatalog } from './songrows';
import { MovingTabList } from './movingtablist';
import { useChatViewport } from './usechatviewport';

export type ChatMessage = RoomEvent;
export function listeningDuration(seconds?: number) {
  if (seconds === undefined) return '—';
  if (seconds < 60) return `${seconds} 秒`;
  const minutes = Math.floor(seconds / 60);
  return minutes < 60 ? `${minutes} 分 ${seconds % 60} 秒` : `${Math.floor(minutes / 60)} 小时 ${minutes % 60} 分`;
}

const avatarColors = ['#e2f0ed', '#e9e5fa', '#fbe9df', '#e0ebf7'];
export function Members({ users, current }: { users: RoomMember[]; current?: Music }) {
  return <Stack spacing={5} maxH="66dvh" overflowY="auto" className="soft-scroll room-members-list" data-empty={!users.length || undefined} pt="2px" pb="6px" pr="4px">
    {users.map((user, index) => <Tooltip key={user.id} label={`${user.name} · 在线${current ? ` / 房间正在播放 ${current.name}` : ''}`} placement="right">
      <Flex align="center" gap={3}>
        <Avatar name={user.name} size="md" bg={avatarColors[index % avatarColors.length]} color="#364d57"><AvatarBadge boxSize="12px" bg="#00c48c" /></Avatar>
        <Box minW={0}>
          <Text fontSize="sm" fontWeight="600" noOfLines={1}>{user.name}</Text>
          <Text fontSize="xs" color="gray.500" mt={1}>累计听歌 {listeningDuration(user.listeningSeconds)}</Text>
        </Box>
      </Flex>
    </Tooltip>)}
    {!users.length && <Text className="room-members-empty" fontSize="sm" color="gray.500">房间里暂时没有其他人</Text>}
  </Stack>;
}

function activityLabel(event: RoomEvent) {
  switch (event.kind) {
    case 'join': return `${event.name} 加入了音趴`;
    case 'like': return `${event.name} 为《${event.songName ?? '歌曲'}》点赞了`;
    default: return `${event.name} 为《${event.songName ?? '歌曲'}》加了红心`;
  }
}

const clock = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit', hour12: false });
function messageTime(sentAt: string) {
  const time = new Date(sentAt);
  return Number.isNaN(time.getTime()) ? '' : clock.format(time);
}

function useMessageExpiration(messages: readonly ChatMessage[], ttlMs = 60_000) {
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (ttlMs <= 0) return;
    const currentNow = Date.now();
    const effectiveNow = Math.max(currentNow, now);
    let hasNewlyExpired = false;
    let nextBoundary: number | null = null;

    for (const message of messages) {
      const sentMs = Date.parse(message.sentAt);
      if (!Number.isFinite(sentMs)) continue;
      const expiresAt = sentMs + ttlMs;
      if (expiresAt <= effectiveNow) {
        if (expiresAt > now) hasNewlyExpired = true;
      } else if (nextBoundary === null || expiresAt < nextBoundary) {
        nextBoundary = expiresAt;
      }
    }

    if (hasNewlyExpired && currentNow > now) {
      setNow(currentNow);
      return;
    }

    if (nextBoundary === null) return;
    const boundary = nextBoundary;
    const delay = Math.max(0, boundary - currentNow);
    const timer = window.setTimeout(() => {
      setNow(Math.max(Date.now(), boundary));
    }, delay);
    return () => window.clearTimeout(timer);
  }, [messages, now, ttlMs]);

  return useCallback((sentAt: string) => {
    const sentMs = Date.parse(sentAt);
    return ttlMs > 0 && Number.isFinite(sentMs) && sentMs + ttlMs <= now;
  }, [now, ttlMs]);
}

const visibleActivityCount = 3;

// The portalled tooltip can outlive its scrolled-off row during the exit animation.
const songTooltipModifiers = [
  { name: 'preventOverflow', options: { tether: false, altAxis: true, padding: 8 } },
];

function ActivityRun({ events, isExpired, onResize }: {
  events: ChatMessage[];
  isExpired: (sentAt: string) => boolean;
  onResize: () => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const hiddenCount = Math.max(0, events.length - visibleActivityCount);
  return <>
    {hiddenCount > 0 && <button type="button" className="room-activity-toggle" aria-expanded={expanded}
      data-expired={events.every(event => isExpired(event.sentAt)) || undefined}
      onClick={() => {
        setExpanded(value => !value);
        // Growing a previously short log changes the distance to the end without a scroll event.
        requestAnimationFrame(onResize);
      }}>
      {expanded ? '收起动态' : `显示更早的 ${hiddenCount} 条动态`}
    </button>}
    {(expanded ? events : events.slice(hiddenCount)).map(event => <Text key={event.id}
      className="room-activity" data-expired={isExpired(event.sentAt) || undefined} data-event-id={event.id}
      data-kind={event.kind} title={messageTime(event.sentAt)}>{activityLabel(event)}</Text>)}
  </>;
}

function chatTimeline(messages: ChatMessage[]) {
  const blocks: ChatMessage[][] = [];
  for (const message of messages) {
    const last = blocks[blocks.length - 1];
    if (message.kind !== 'chat' && last && last[0].kind !== 'chat') last.push(message);
    else blocks.push([message]);
  }
  return blocks;
}

function continuesChat(previous: ChatMessage | undefined, message: ChatMessage) {
  if (previous?.kind !== 'chat' || !message.userId || previous.userId !== message.userId ||
      previous.name !== message.name || previous.songId !== message.songId || previous.songName !== message.songName) return false;
  const gap = Date.parse(message.sentAt) - Date.parse(previous.sentAt);
  return gap >= 0 && gap <= 120_000;
}

type MentionState = { start: number; end: number; query: string };

function mentionAtCursor(value: string, cursor: number): MentionState | null {
  const before = value.slice(0, cursor);
  const at = before.lastIndexOf('@');
  if (at < 0 || (at > 0 && !/\s/.test(before[at - 1]))) return null;
  const query = before.slice(at + 1);
  if (/[@\s]/.test(query)) return null;
  return { start: at, end: cursor, query };
}

export function RoomChat({ users,play,openCatalog,song,messages, userId, draft, onDraft, send, sending, fadeAfterMs = 60_000 }: {
  users: RoomMember[]; play:(id:string)=>void; openCatalog:OpenCatalog; song?:Music;
  messages: ChatMessage[];
  userId: string;
  draft: string;
  onDraft: (value: string) => void;
  send: () => void;
  sending: boolean;
  fadeAfterMs?: number;
}) {
  const isExpired = useMessageExpiration(messages, fadeAfterMs);
  const chatIds = useMemo(() => messages.filter(message => message.kind === 'chat').map(message => message.id), [messages]);
  const timeline = useMemo(() => chatTimeline(messages), [messages]);
  const { scrollRef, focusedId, arrivingId, unread, onScroll, onPointerMove, onPointerLeave, onFocusCapture, onBlurCapture, followLatest } = useChatViewport(chatIds);
  const inputRef = useRef<HTMLInputElement>(null);
  const mentionRootRef = useRef<HTMLDivElement>(null);
  const mentionId = `room-chat-mentions-${useId().replace(/:/g, '')}`;
  const [mention, setMention] = useState<MentionState | null>(null);
  const [mentionIndex, setMentionIndex] = useState(0);
  const mentionUsers = useMemo(() => {
    if (!mention) return [];
    const query = mention.query.toLocaleLowerCase();
    return users.filter(user => user.name.toLocaleLowerCase().includes(query)).slice(0, 8);
  }, [mention, users]);

  useEffect(() => {
    setMentionIndex(index => Math.min(index, Math.max(0, mentionUsers.length - 1)));
  }, [mentionUsers.length]);
  useEffect(() => {
    if (!draft) setMention(null);
  }, [draft]);

  const refreshMention = useCallback((value: string, cursor: number) => {
    const next = mentionAtCursor(value, cursor);
    setMention(next);
    if (!next) setMentionIndex(0);
  }, []);
  const updateDraft = useCallback((value: string, cursor = value.length) => {
    onDraft(value);
    refreshMention(value, cursor);
  }, [onDraft, refreshMention]);
  const insertMention = useCallback((member: RoomMember) => {
    const input = inputRef.current;
    const cursor = input?.selectionStart ?? draft.length;
    const state = mentionAtCursor(draft, cursor) ?? mention;
    if (!state) return;
    const text = `@${member.name} `;
    const value = `${draft.slice(0, state.start)}${text}${draft.slice(state.end)}`;
    const nextCursor = state.start + text.length;
    updateDraft(value, nextCursor);
    window.setTimeout(() => {
      input?.focus();
      input?.setSelectionRange(nextCursor, nextCursor);
    }, 0);
  }, [draft, mention, updateDraft]);

  return <div className="open-room-chat">
    <div className="open-room-chat-viewport">
      <Box ref={scrollRef} className="open-room-chat-log soft-scroll" role="log" aria-label="房间聊天" tabIndex={0}
        onScroll={onScroll} onPointerMove={onPointerMove} onPointerLeave={onPointerLeave} onFocusCapture={onFocusCapture} onBlurCapture={onBlurCapture}>
        {!messages.length && <Text className="room-empty-chat">还没有消息</Text>}
        {timeline.map((events, index) => {
          const [message] = events;
          if (message.kind !== 'chat') return <ActivityRun key={message.id} events={events} isExpired={isExpired} onResize={onScroll} />;

          const previous = timeline[index - 1]?.[0];
          const expired = isExpired(message.sentAt);
          // A visible message must keep its author when the preceding one fades out.
          const continuation = continuesChat(previous, message) && expired === isExpired(previous.sentAt);
          const mine = Boolean(userId && message.userId === userId);
          const author = mine ? '我' : message.name;
          const time = messageTime(message.sentAt);
          const card=message.content?.match(/^\[(song|artist|album)\/(\d{1,20})\] (.+)$/);
          const reply=()=>{const value='@'+message.name+' 「'+(message.content??'').slice(0,52)+'」 ';updateDraft(value);inputRef.current?.focus()};
          const react=()=>window.dispatchEvent(new CustomEvent('mp-react',{detail:message.id}));
          const entry = <article className="open-room-chat-entry" tabIndex={0}
              onDoubleClick={event => { if (!(event.target as Element).closest('button')) react(); }}
              onPointerUp={event => {
                if (event.pointerType === 'touch' && !(event.target as Element).closest('button'))
                  event.currentTarget.focus({ preventScroll: true });
              }}
              data-continuation={continuation || undefined} data-mine={mine || undefined}
              data-expired={expired || undefined} data-chat-id={message.id} data-event-id={message.id} data-kind="chat" data-playing-song={message.songName || undefined}
              data-focused={message.id === focusedId || undefined} data-arriving={message.id === arrivingId || undefined}>
              <span className="open-room-chat-author" title={`${author} · ${time}`}>{author}</span>
              <div className="open-room-chat-body">
                {card?<Flex align="center" gap={1} wrap="wrap"><button className="mp-card" onClick={()=>card[1]==='song'?openSong(card[2]):openCatalog({kind:card[1] as 'album'|'artist',id:card[2],name:card[3]})}>{card[1]==='song'?'♫':card[1]==='album'?'专辑':'歌手'} · {card[3]}</button>{card[1]==='song'&&<button onClick={()=>play(card[2])}><RequestText id={card[2]}/></button>}</Flex>:<p className="open-room-chat-text">{message.content}</p>}
                {!!message.reactions && <button type="button" className="mp-chat-reaction" onClick={react}>👍 {message.reactions}</button>}
              </div>
              <time dateTime={message.sentAt}>{time}</time>
              <div className="mp-chat-links" role="group" aria-label="消息操作">
                <button type="button" aria-label="引用" title="引用" onClick={reply}>
                  <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M10 5 3 12l7 7M3 12h11c5 0 7 2 7 7" /></svg>
                </button>
                {message.songId && /^\d+$/.test(message.songId) &&
                  <button type="button" aria-label="当时歌曲" title="当时歌曲" onClick={() => openSong(message.songId!)}>
                    <svg viewBox="0 0 24 24" aria-hidden="true">
                      <path d="M9 18V5l12-2v13M9 9l12-2" />
                      <ellipse cx="6" cy="18" rx="3" ry="2.5" /><ellipse cx="18" cy="16" rx="3" ry="2.5" />
                    </svg>
                  </button>}
              </div>
            </article>;
          const metadata = [
            continuation && `${author} · ${time}`,
            message.songName && `发送时播放《${message.songName}》`,
          ].filter(Boolean).join(' · ');
          return <Tooltip key={message.id} label={metadata} openDelay={200} placement="left"
            closeOnScroll modifiers={songTooltipModifiers} hasArrow>{entry}</Tooltip>;
        })}
      </Box>
      {unread > 0 && <Button size="sm" variant="ghost" className="room-glass-button room-chat-unread" onClick={followLatest}>
        {unread} 条新消息
      </Button>}
    </div>
    <form className="open-room-chat-form" onSubmit={event => { event.preventDefault(); send(); }}>
      <button type="button" disabled={!song} title="插入当前歌曲时间" aria-label="插入时间戳" onClick={()=>{
        const sec=Math.floor(Number(document.querySelector('[aria-label="房间播放进度"]')?.getAttribute('aria-valuenow'))||0);
        updateDraft((Math.floor(sec/60)+':'+String(sec%60).padStart(2,'0')+' '+(song?'《'+song.name+'》 ':'')+draft).slice(0,500))}}>◷</button>
      <div className="chat-compose-field" ref={mentionRootRef}>
        <Input ref={inputRef} size="sm" aria-label="聊天消息" placeholder="聊聊这首歌…" value={draft} maxLength={500}
          role="combobox" aria-autocomplete="list" aria-expanded={Boolean(mention)}
          aria-controls={mention ? mentionId : undefined}
          aria-activedescendant={mention && mentionUsers.length ? `${mentionId}-${mentionIndex}` : undefined}
          onChange={event => {
            const value = event.target.value;
            onDraft(value);
            refreshMention(value, event.target.selectionStart ?? value.length);
          }}
          onSelect={event => refreshMention(event.currentTarget.value, event.currentTarget.selectionStart ?? event.currentTarget.value.length)}
          onKeyDown={event => {
            if (mention && mentionUsers.length && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
              event.preventDefault();
              setMentionIndex(index => (index + (event.key === 'ArrowDown' ? 1 : mentionUsers.length - 1)) % mentionUsers.length);
            } else if (mention && mentionUsers.length && (event.key === 'Enter' || event.key === 'Tab')) {
              event.preventDefault();
              insertMention(mentionUsers[mentionIndex]);
            } else if (event.key === 'Escape' && mention) {
              event.preventDefault();
              setMention(null);
            }
          }}
          onBlur={event => {
            if (!mentionRootRef.current?.contains(event.relatedTarget)) window.setTimeout(() => setMention(null), 0);
          }} />
        {mention && <div className="room-chat-mentions" id={mentionId} role="listbox" aria-label="提及成员">
          {mentionUsers.length ? mentionUsers.map((member, index) => <button type="button" role="option" id={`${mentionId}-${index}`} aria-selected={index === mentionIndex} key={member.id}
            onMouseDown={event => { event.preventDefault(); insertMention(member); }}><Avatar size="xs" name={member.name} /><span>{member.name}</span></button>) : <Text className="room-chat-mentions-empty">没有匹配的成员</Text>}
        </div>}
      </div>
      <IconButton size="sm" variant="ghost" className="room-glass-button" aria-label="发送消息" type="submit"
        icon={<ArrowForwardIcon />} isLoading={sending} isDisabled={!draft.trim()} />
    </form>
  </div>;
}

export function RoomPlaybackLists({ discover, seconds, replay, queue, start, paused, current, top, move, remove, history, onOpen }: {
  discover:()=>void; seconds:number; replay: (id:string)=>Promise<void>;
  queue: MusicOrderAction[]; start?: number; paused: boolean;
  current?: Music;
  top: (id: string) => void;
  move: (id: string, targetId: string, after: boolean) => void;
  remove: (id: string) => Promise<boolean>;
  history: PlayedSong[];
  onOpen: OpenCatalog;
}) {
  return <Tabs className="room-playback-lists" colorScheme="teal" isLazy lazyBehavior="keepMounted" variant="soft-rounded">
    <MovingTabList fill labels={[`待播 ${queue.length}`, `已播 ${history.length}`]} />
    <TabPanels pt={3}>
      <TabPanel p={0}><Box className="room-list-scroll soft-scroll" aria-label="待播歌曲">
        <MusicQueue discover={discover} seconds={seconds} start={start} paused={paused} queue={queue} current={current} top={top} move={move} remove={remove} onOpen={onOpen} />
      </Box></TabPanel>
      <TabPanel p={0}><Box className="room-list-scroll soft-scroll" aria-label="已播放歌曲">
        <PlaybackHistory replay={replay} history={history} onOpen={onOpen} />
      </Box></TabPanel>
    </TabPanels>
  </Tabs>;
}
