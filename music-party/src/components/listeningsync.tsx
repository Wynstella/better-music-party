import { Box, Flex, Switch, Text } from '@chakra-ui/react';
import { useEffect, useState } from 'react';
import { getNeteaseVisitorLoginStatus, setListeningSync } from '../api/api';

export function ListeningSync() {
  const [login, setLogin] = useState<Awaited<ReturnType<typeof getNeteaseVisitorLoginStatus>>>();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (saving) return;
    let live = true;
    const refresh = () => getNeteaseVisitorLoginStatus()
      .then(value => { if (live) setLogin(value); })
      .catch(() => { if (live) setLogin(undefined); });
    void refresh();
    window.addEventListener('focus', refresh);
    return () => { live = false; window.removeEventListener('focus', refresh); };
  }, [saving]);

  async function toggle(enabled: boolean) {
    if (!login?.account || saving) return;
    setSaving(true);
    setError('');
    try {
      const result = await setListeningSync(login.account, enabled);
      setLogin({ ...login, syncEnabled: result.syncEnabled });
    } catch {
      setError('保存失败，请确认登录状态后重试。');
    } finally { setSaving(false); }
  }

  return <Box className="settings-section">
    <Flex align="center" justify="space-between" gap={3}>
      <Text as="label" htmlFor="listening-sync">同步网易云听歌记录</Text>
      <Switch id="listening-sync" colorScheme="teal" isChecked={!!login?.syncEnabled}
        isDisabled={saving || !login?.account} onChange={e => void toggle(e.target.checked)} />
    </Flex>
    <Text mt={2} fontSize="sm" opacity={0.8}>
      {!login ? '正在确认账号，若长时间无响应请重新打开设置。' : login.account
        ? '仅同步本人账号可完整播放的歌曲。实际播放后提交开始记录，切歌时提交收听秒数。关闭后停止上报，已提交的记录会保留。'
        : '请先扫码登录自己的网易云账号。'}
    </Text>
    {error && <Text role="alert" fontSize="sm">{error}</Text>}
  </Box>;
}
