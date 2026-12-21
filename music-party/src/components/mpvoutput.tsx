import { schedulePlayback, tracePlayback } from '../utils/playbackscheduler';
import { ModalContent, WindowOverlay } from './windowmotion';
import { SettingsIcon } from '@chakra-ui/icons';
import { Alert, AlertIcon, Box, Button, Collapse, Flex, FormControl, FormLabel, Input, Link, Modal, ModalBody, ModalCloseButton,
  ModalHeader, Select, Slider, SliderFilledTrack, SliderThumb, SliderTrack,
  Stack, Switch, Text, useDisclosure } from '@chakra-ui/react';
import { RefObject, useEffect, useRef, useState } from 'react';
import { acceptLocalDesktopPairing, helperRequest, helperToken, MpvDevice, MpvPreferences, MpvState, pairHelper, readMpvPreferences, saveMpvPreferences, stopHelperOnPageExit } from '../api/mpv';

type Playback = {
  leader:boolean;
  url: string; playbackId: string; position: () => number; paused: boolean; preserveIntro: () => boolean;
  next?: { playbackId: string; url: string };
};
type PlaybackSample = MpvState & { playbackId: string; receivedAt: number };
export function useMpvOutput(playback: Playback) {
  const [enabled, setEnabled] = useState(false);
  const [preferences, setPreferences] = useState<MpvPreferences>({ device: 'auto', exclusive: true, volume: 100 });
  const [state, setState] = useState<PlaybackSample>({ position: 0, duration: 0, paused: true, active: false, playbackId: '', receivedAt: 0 });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const session = useRef('');
  const latest = useRef({ playback, preferences });
  latest.current = { playback, preferences };
  const immediate = useRef<(forceSeek?: boolean) => void>(() => undefined);
  const activeRef = useRef(false);
  const flight = useRef<Promise<void>>();

  useEffect(() => {
    session.current = window.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random()}`;
    setPreferences(readMpvPreferences());
    let cancelled = false;
    try {
      void acceptLocalDesktopPairing().then(async () => {
        if (localStorage.getItem('music-party.mpv-enabled') === 'true' && helperToken()) {
          const result = await helperRequest<{ installed: boolean }>('status');
          if (!cancelled && result.installed) { activeRef.current = true; setEnabled(true); }
        }
      }).catch(e => { if (!cancelled) setError(e.message); });
    } catch { }
    let probing=false;
    const reconnect=async()=>{
      if(cancelled||probing||activeRef.current||!helperToken()||localStorage.getItem('music-party.mpv-enabled')!=='true')return;
      probing=true;
      try{const result=await helperRequest<{installed:boolean}>('status',undefined,4000);
        if(!cancelled&&result.installed&&localStorage.getItem('music-party.mpv-enabled')==='true'){activeRef.current=true;setEnabled(true);setError('')}
      }catch{}finally{probing=false}
    };
    const retry=window.setInterval(reconnect,6000);
    window.addEventListener('online',reconnect);
    return () => { cancelled = true; window.clearInterval(retry);window.removeEventListener('online',reconnect); };
  }, []);

  useEffect(() => {
    if (!enabled||!playback.leader) return;
    let disposed = false;
    let pending = false;
    let pendingForceSeek = false;
    let lastActive = '';
    const perform = async (forceSeek = false) => {
      const { playback: song, preferences: options } = latest.current;
      const isCurrent = () => {
        const current = latest.current.playback;
        return !disposed && current.playbackId === song.playbackId && current.url === song.url && current.paused === song.paused;
      };
      try {
        const sentAt = performance.now();
        const result = await helperRequest<MpvState>('sync', { session: session.current, playbackId: song.playbackId,
          url: song.url ? new URL(song.url, window.location.origin).href : null, position: song.url ? song.position() : 0,
          paused: song.paused, forceSeek, preserveIntro: song.preserveIntro(), ...options,
          next: song.next && { playbackId: song.next.playbackId, url: new URL(song.next.url, window.location.origin).href },
        }, lastActive===song.playbackId ? 8500 : 45000);
        const completedAt = performance.now();
        const rtt = Math.max(0, completedAt - sentAt);
        const receivedAt = completedAt - Math.min(150, rtt * 0.25);
        if (isCurrent() && result.active && !result.paused && lastActive !== song.playbackId) {
          lastActive = song.playbackId;
          tracePlayback('mpv-active', song.playbackId, { position: result.position, duration: result.duration });
        }
        if (isCurrent()) { setState({ ...result, playbackId: song.playbackId, receivedAt }); setError(''); }
      } catch (e) {
        if (isCurrent()) { setError(e instanceof Error ? e.message : 'mpv 输出失败'); setState(s => ({ ...s, active: false, paused: true })); }
      }
    };
    const sync = (forceSeek = false) => {
      if (disposed || !activeRef.current) return;
      if (flight.current) { pending = true; pendingForceSeek = pendingForceSeek || forceSeek; return; }
      const task = perform(forceSeek);
      flight.current = task;
      void task.finally(() => {
        if (flight.current === task) flight.current = undefined;
        if (pending && !disposed) {
          const nextForce = pendingForceSeek;
          pending = false;
          pendingForceSeek = false;
          sync(nextForce);
        }
      });
    };
    immediate.current = (forceSeek = false) => { void sync(forceSeek); };
    void sync();
    const cancelSync = schedulePlayback(() => sync(), 2500, true);
    const release = () => {
      const finish = flight.current ?? Promise.resolve();
      void finish.then(() => helperRequest('stop', { session: session.current })).catch(() => undefined);
    };
    const pageExit = () => stopHelperOnPageExit(session.current);
    const becameVisible = () => { if (!document.hidden) sync(); };
    window.addEventListener('pagehide', pageExit);
    document.addEventListener('visibilitychange', becameVisible);
    return () => {
      disposed = true; cancelSync(); immediate.current = () => undefined;
      window.removeEventListener('pagehide', pageExit);
      document.removeEventListener('visibilitychange', becameVisible);
      if (activeRef.current) release();
    };
  }, [enabled,playback.leader]);

  useEffect(() => { immediate.current(); }, [playback.url, playback.playbackId, playback.paused, playback.next?.playbackId, playback.next?.url, preferences]);

  const update = (changes: Partial<MpvPreferences>) => {
    setPreferences(current => { const next = { ...current, ...changes }; saveMpvPreferences(next); return next; });
  };
  const enable = async (pauseBrowser: () => void) => {
    setBusy(true); setError('');
    try {
      const status = await helperRequest<{ installed: boolean }>('status');
      if (!status.installed) await helperRequest('install', {}, 660000);
      pauseBrowser();
      activeRef.current = true; setEnabled(true);
      localStorage.setItem('music-party.mpv-enabled', 'true');
    } catch (e) { setError(e instanceof Error ? e.message : '无法启用 mpv'); }
    finally { setBusy(false); }
  };
  const disable = async () => {
    setBusy(true); setError('');
    activeRef.current = false;
    try {
      await flight.current;
      if (enabled) await helperRequest('stop', { session: session.current });
      activeRef.current = false; setEnabled(false);
      localStorage.setItem('music-party.mpv-enabled', 'false');
    } catch (e) { setError(`${e instanceof Error ? e.message : '无法停止 mpv'} 如需强制切回浏览器，请先从托盘菜单退出音频助手，再点下方按钮。`); }
    finally { setBusy(false); }
  };
  const forceBrowser = () => {
    activeRef.current = false; setEnabled(false); setError('');
    try { localStorage.setItem('music-party.mpv-enabled', 'false'); } catch { }
  };
  return { enabled, preferences, update, state, error, setError, busy, enable, disable, forceBrowser,
    sync: (forceSeek = false) => immediate.current(forceSeek) };
}

function nonEmptyText(value: string | null | undefined): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function positiveFinite(value: number | null | undefined): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined;
}

function formatExclusiveLabel(requested?: boolean | null, verified?: boolean | null): string | undefined {
  const hasRequested = typeof requested === 'boolean';
  const hasVerified = typeof verified === 'boolean';
  if (!hasRequested && !hasVerified) return undefined;
  if (verified === true) return requested === false ? '未请求独占 · 已验证独占' : '已请求独占 · 已验证独占';
  if (verified === false) return requested === true ? '已请求独占 · 实际未独占' : '共享输出（已确认非独占）';
  return requested ? '已请求独占（mpv 未校验）' : '已请求共享输出';
}

function buildTelemetryItems(state: MpvState): Array<{ label: string; value: string }> {
  const items: Array<{ label: string; value: string }> = [];
  const format = nonEmptyText(state.format);
  if (format) items.push({ label: '封装格式', value: format });
  const codec = nonEmptyText(state.codec);
  if (codec) items.push({ label: '音频编码', value: codec });
  const sampleRate = positiveFinite(state.sampleRate);
  if (sampleRate !== undefined) {
    const khz = Number((sampleRate / 1000).toFixed(2));
    items.push({ label: '输出采样率', value: `${sampleRate} Hz（${khz} kHz）` });
  }
  const bitDepth = positiveFinite(state.bitDepth);
  if (bitDepth !== undefined) items.push({ label: '输出位深', value: `${bitDepth} bit` });
  const sampleFormat = nonEmptyText(state.sampleFormat);
  if (sampleFormat) items.push({ label: '输出采样格式', value: sampleFormat });
  const bitrate = positiveFinite(state.bitrate);
  if (bitrate !== undefined) {
    items.push({ label: '音频码率', value: bitrate >= 1000 ? `${Math.round(bitrate / 1000)} kbps` : `${Math.round(bitrate)} bps` });
  }
  const device = nonEmptyText(state.device);
  if (device) items.push({ label: '输出设备', value: device === 'auto' ? 'Windows 默认输出设备 (auto)' : device });
  const exclusive = formatExclusiveLabel(state.exclusiveRequested, state.exclusiveVerified);
  if (exclusive) items.push({ label: '独占状态', value: exclusive });
  return items;
}

export function MpvOutputSettings({ output, pauseBrowser, onOpen, finalFocusRef }: {
  output: ReturnType<typeof useMpvOutput>; pauseBrowser: () => void;
  onOpen?: () => void; finalFocusRef?: RefObject<HTMLButtonElement>;
}) {
  const modal = useDisclosure();
  const details = useDisclosure();
  const outputTrigger = useRef<HTMLButtonElement>(null);
  const telemetryItems = output.enabled && output.state.active ? buildTelemetryItems(output.state) : [];
  const [code, setCode] = useState('');
  const [paired, setPaired] = useState(false);
  const [devices, setDevices] = useState<MpvDevice[]>([]);
  const [working, setWorking] = useState(false);
  const [message, setMessage] = useState('');
  const [installed, setInstalled] = useState(false);
  const refresh = async () => {
    const status = await helperRequest<{ installed: boolean; message: string }>('status');
    setPaired(true); setInstalled(status.installed); setMessage(status.message);
    if (status.installed) setDevices((await helperRequest<{ devices: MpvDevice[] }>('devices', {})).devices);
  };
  const action = async (run: () => Promise<void>) => {
    setWorking(true); output.setError('');
    try { await run(); } catch (e) { output.setError(e instanceof Error ? e.message : '操作失败'); }
    finally { setWorking(false); }
  };
  useEffect(() => {
    if (!modal.isOpen) return;
    if (helperToken()) void action(refresh);
    const timer = window.setInterval(() => {
      if (helperToken()) void helperRequest<{ installed: boolean; message: string }>('status').then(s => {
        setMessage(s.message); setInstalled(s.installed);
      }).catch(() => undefined);
    }, 2000);
    return () => window.clearInterval(timer);
    // Probe once on open. Further enumeration is user initiated.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [modal.isOpen]);
  return <>
    <Button ref={outputTrigger} size="sm" variant="ghost" leftIcon={<SettingsIcon />} onClick={() => { onOpen?.(); modal.onOpen(); }} aria-label="音频输出设置">
      {output.enabled ? (output.preferences.exclusive ? 'mpv · 独占' : 'mpv · 共享') : '浏览器播放'}
    </Button>
    <Modal isOpen={modal.isOpen} onClose={modal.onClose} size="lg" scrollBehavior="inside" isCentered finalFocusRef={finalFocusRef ?? outputTrigger}>
      <WindowOverlay /><ModalContent className="party-subwindow" origin={outputTrigger} borderRadius="20px"><ModalHeader>你的音频输出</ModalHeader><ModalCloseButton aria-label="关闭音频输出设置" />
        <ModalBody pb={7}><Stack spacing={5}>
          <Text color="gray.500" fontSize="sm">设置只影响这台电脑。歌曲和进度仍与房间同步。</Text>
          <FormControl display="flex" alignItems="center" justifyContent="space-between">
            <FormLabel htmlFor="mpv-enabled" mb={0}>使用 mpv 本地播放</FormLabel>
            <Switch id="mpv-enabled" isChecked={output.enabled} isDisabled={working || output.busy}
              onChange={e => { if (e.target.checked) void output.enable(pauseBrowser); else void output.disable(); }} />
          </FormControl>
          {output.error && <Alert status="error" borderRadius="12px" fontSize="sm"><AlertIcon />{output.error}</Alert>}
          {output.enabled && output.error && <Stack spacing={2}>
            {output.error.includes('无法连接本地音频助手') && <Button size="sm" colorScheme="teal" variant="outline"
              onClick={() => void action(async () => { await refresh(); output.sync(); })}>重试连接本地助手</Button>}
            <Button size="sm" variant="outline" isLoading={output.busy} onClick={() => void output.disable()}>停止 mpv，切回浏览器</Button>
          </Stack>}
          {output.enabled && (output.error.includes('强制切回浏览器') || output.error.includes('无法连接本地音频助手')) && <Button size="sm" variant="ghost" onClick={output.forceBrowser}>已从托盘退出助手，强制切回浏览器</Button>}
          {!paired && <Box bg="gray.50" p={4} borderRadius="12px">
            <Text fontWeight="600" mb={2}>首次使用：运行 Windows 本地音频助手</Text>
            <Text fontSize="sm" color="gray.600" mb={3}>下载后打开助手，把窗口里的配对码填在下方。浏览器询问本地网络权限时请选择允许。</Text>
            <Link href="/downloads/BetterMusicParty.Audio.exe" download color="teal.700">下载音频助手（Windows x64）</Link>
            <Input aria-label="音频助手配对码" inputMode="numeric" maxLength={8} placeholder="8 位配对码" value={code}
              onChange={e => setCode(e.target.value.replace(/\D/g, ''))} mt={3} />
            <Button mt={3} size="sm" colorScheme="teal" isLoading={working} isDisabled={code.length !== 8 || output.busy}
              onClick={() => void action(async () => { await pairHelper(code); setCode(''); await refresh(); })}>连接本地助手</Button>
          </Box>}
          {paired && <Text fontSize="sm" color="teal.700">{output.busy ? '正在准备 mpv，请查看助手中的下载进度…' : message || '本地助手已连接'}</Text>}
          {paired && !installed && <Text fontSize="sm" color="gray.600">开启 mpv 时会自动下载、校验并安装便携版。已有 mpv？在助手窗口点击“选择已有 mpv.exe”。</Text>}
          <FormControl><FormLabel fontSize="sm">输出设备</FormLabel>
            <Select aria-label="mpv 输出设备" value={output.preferences.device} isDisabled={output.busy || working}
              onChange={e => output.update({ device: e.target.value })}>
              <option value="auto">Windows 默认输出设备</option>
              {!devices.some(d => d.name === output.preferences.device) && output.preferences.device !== 'auto' &&
                <option value={output.preferences.device}>已保存的设备（刷新列表查看名称）</option>}
              {devices.map(d => <option key={d.name} value={d.name}>{d.description}</option>)}
            </Select>
            <Button mt={2} size="xs" variant="ghost" isDisabled={!paired || !installed || output.busy} isLoading={working}
              onClick={() => void action(refresh)}>刷新设备列表</Button>
            {output.enabled && <Text fontSize="xs" color="gray.500" mt={1}>播放中可直接刷新设备列表，切换设备时会重新打开音频输出。</Text>}
          </FormControl>
          <FormControl display="flex" alignItems="center" justifyContent="space-between">
            <FormLabel htmlFor="mpv-exclusive" mb={0}>WASAPI 独占输出</FormLabel>
            <Switch id="mpv-exclusive" isChecked={output.preferences.exclusive} isDisabled={output.busy}
              onChange={e => output.update({ exclusive: e.target.checked })} />
          </FormControl>
          <Text fontSize="xs" color="gray.500" mt={-3}>独占时，其他软件可能无法使用同一声卡。独占不可用时会提示错误，你可以关闭此项使用共享输出。</Text>
          <FormControl><FormLabel fontSize="sm">mpv 个人音量 · {output.preferences.volume}%</FormLabel>
            <Slider aria-label="mpv 个人音量" value={output.preferences.volume} min={0} max={100} step={1}
              onChange={volume => output.update({ volume })}><SliderTrack><SliderFilledTrack bg="teal.500" /></SliderTrack><SliderThumb /></Slider>
          </FormControl>
          {telemetryItems.length > 0 && <Box>
            <Button size="xs" variant="ghost" onClick={details.onToggle} aria-expanded={details.isOpen} px={1}>
              {details.isOpen ? '收起当前输出信息' : '查看当前输出信息'}
            </Button>
            <Collapse in={details.isOpen} animateOpacity>
              <Stack spacing={1.5} bg="var(--surface-muted)" p={3} mt={2} borderRadius="12px" fontSize="xs">
                {telemetryItems.map(item => (
                  <Flex key={item.label} justify="space-between" gap={3}>
                    <Text color="gray.500" flexShrink={0}>{item.label}</Text>
                    <Text color="inherit" textAlign="right" wordBreak="break-word">{item.value}</Text>
                  </Flex>
                ))}
              </Stack>
            </Collapse>
          </Box>}
          {paired && !output.enabled && <Button size="sm" variant="ghost" onClick={() => { setPaired(false); setCode(''); }}>重新配对</Button>}
        </Stack></ModalBody>
      </ModalContent>
    </Modal>
  </>;
}
