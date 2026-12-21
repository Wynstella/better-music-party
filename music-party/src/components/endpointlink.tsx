import { Box, Button, Flex, Switch, Text } from '@chakra-ui/react';
import { useEffect, useRef, useState } from 'react';
import { helperRequest, helperToken } from '../api/mpv';

type Endpoint = {
  name: string; key: string; percent: number; muted: boolean; hardware: boolean;
  step: number; steps: number; adjustable: boolean;
};

// Never restore write permission from storage. An opt-in belongs to this tab,
// assistant stream, and physical endpoint only. Reads never send a direction.
export function useEndpointLink(device: string, leader: boolean) {
  const [local, setLocal] = useState(false);
  const [expanded, expand] = useState(false);
  const [endpoint, setEndpoint] = useState<Endpoint>();
  const [binding, bind] = useState('');
  const [hint, setHint] = useState('');
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const sequence = useRef(0);
  const lastStep = useRef(-1000);
  const linked = Boolean(leader && local && binding && endpoint?.key === binding && endpoint?.adjustable && !endpoint.muted);
  const disable = (message = '') => { bind(''); setHint(message); };
  useEffect(() => {
    const check = () => {
      disable();
      setLocal(location.origin === 'http://127.0.0.1:5000' && !!helperToken());
    };
    check();
    const clear = () => disable();
    const stored = (e: StorageEvent) => { if (e.key === 'music-party.mpv-token' || !e.key) check(); };
    window.addEventListener('music-party-local-paired', check);
    window.addEventListener('storage', stored);
    window.addEventListener('pagehide', clear);
    return () => {
      window.removeEventListener('music-party-local-paired', check);
      window.removeEventListener('storage', stored);
      window.removeEventListener('pagehide', clear);
    };
  }, []);
  useEffect(() => {
    setEndpoint(undefined);
    disable();
    setBusy(false);
    pending.current = false;
    return () => { sequence.current++; };
  }, [device, local, leader]);
  const probe = async (direction: -1 | 0 | 1, session?: string) => {
    if (!local || !leader || pending.current) return;
    if (direction && (!session || !linked || !endpoint || endpoint.muted ||
      (direction < 0 ? !endpoint.step : endpoint.step >= endpoint.steps - 1) || performance.now() - lastStep.current < 200)) return;
    const seq = sequence.current;
    if (direction) { lastStep.current = performance.now(); setBusy(true); }
    pending.current = true;
    try {
      const {endpoint: fresh} = await helperRequest<{endpoint: Endpoint | null}>('endpoint', direction
        ? {device, direction, key: binding, expected: endpoint!.step, session} : {device}, 2400);
      if (seq !== sequence.current) return;
      setEndpoint(fresh ?? undefined);
      if (!fresh) disable('没有读到当前输出设备。');
      else if (binding && (fresh.key !== binding || !fresh.adjustable || fresh.muted)) disable('设备或静音状态变化，联动已关闭。');
      else if (direction) setHint('');
    } catch (error) {
      if (seq !== sequence.current) return;
      setEndpoint(undefined);
      disable(error instanceof Error ? error.message : '音频助手暂不可用');
    } finally {
      if (seq === sequence.current) { pending.current = false; setBusy(false); }
    }
  };
  const latest = useRef(probe);
  latest.current = probe;
  useEffect(() => {
    if (!leader || !local || (!expanded && !linked)) return;
    void latest.current(0);
    const timer = window.setInterval(() => void latest.current(0), linked ? 1600 : 3500);
    return () => window.clearInterval(timer);
  }, [local, leader, expanded, linked, device]);
  return { local: local && leader, linked, endpoint, hint, busy, expanded, expand, disable,
    toggle: () => {
      if (linked) disable();
      else if (endpoint?.adjustable && !endpoint.muted) { setHint(''); bind(endpoint.key); }
    },
    step: (direction: 1 | -1, session?: string) => void latest.current(direction, session),
  };
}

export function EndpointSettings({ link, session }: { link: ReturnType<typeof useEndpointLink>; session?: string }) {
  useEffect(()=>()=>link.expand(false),[link.expand]);
  if (!link.local) return null;
  const {endpoint: device, linked} = link;
  return <Box as="details" open={link.expanded} onToggle={(e: React.SyntheticEvent<HTMLDetailsElement>) => link.expand(e.currentTarget.open)}>
    <Flex as="summary" cursor="pointer" justify="space-between" align="center" fontSize="sm" py={2}>
      <span>小尾巴音量</span>
      <Text as="span" opacity={.74}>{linked ? '已联动 · ' + device?.percent + '%' : '未联动'}　{link.expanded ? '−' : '＋'}</Text>
    </Flex>
    <Box py={2}>
      {device && <Flex gap={2} align="center" justify="space-between" mb={2}>
        <Text fontSize="sm">{device.name} · {device.muted ? '已静音' : device.percent + '%'}{device.steps > 1 && '　' + device.step + ' / ' + (device.steps - 1) + ' 档'}</Text>
        {device.adjustable && <Switch aria-label="联动 DC04U 音量" size="sm" isChecked={linked}
          isDisabled={device.muted && !linked} onChange={link.toggle}/>}
      </Flex>}
      {linked && device && <Flex gap={2} mb={2}>
        <Button size="sm" isDisabled={!session || link.busy || device.step === 0} onClick={() => link.step(-1, session)}>降低一档</Button>
        <Button size="sm" isDisabled={!session || link.busy || device.step >= device.steps - 1} onClick={() => link.step(1, session)}>提高一档</Button>
      </Flex>}
      <Text role="status" fontSize="sm" opacity={.76}>{link.hint || (!device ? '正在读取当前输出…' :
        !device.adjustable ? '仅支持有硬件音量控制的 DC04U。' : device.muted ? '当前已静音，联动不会自动解除静音。' :
        linked && !session ? '正在连接本地助手…' :
        '联动只在本次收听有效。按钮或任务栏封面上的滚轮会调节整台设备的音量，mpv 软件音量保持不变。')}</Text>
    </Box>
  </Box>;
}
