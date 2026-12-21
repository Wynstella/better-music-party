export const AUDIO_HELPER = 'http://127.0.0.1:47836/v1';
const TOKEN_KEY = 'music-party.mpv-token';
export type MpvDevice = { name: string; description: string };
export type MpvState = {
  position: number;
  duration: number;
  paused: boolean;
  active: boolean;
  openMilliseconds?: number | null;
  sampleRate?: number | null;
  usedPrepared?: boolean;
  format?: string | null;
  sampleFormat?: string | null;
  codec?: string | null;
  bitDepth?: number | null;
  bitrate?: number | null;
  device?: string | null;
  exclusiveRequested?: boolean | null;
  exclusiveVerified?: boolean | null;
};
export type MpvPreferences = { device: string; exclusive: boolean; volume: number };

export function helperToken() { try { return localStorage.getItem(TOKEN_KEY) ?? ''; } catch { return ''; } }
export async function helperRequest<T>(path: string, body?: unknown, timeout = 12000): Promise<T> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeout);
  try {
    const token = helperToken();
    const response = await fetch(`${AUDIO_HELPER}/${path}`, {
      method: body === undefined ? 'GET' : 'POST', signal: controller.signal,
      headers: { ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      credentials: 'omit', cache: 'no-store',
    });
    if (response.status === 401) {
      try { localStorage.removeItem(TOKEN_KEY); } catch { }
      throw new Error('请在本地音频助手中查看配对码，重新连接。');
    }
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.message ?? '本地音频助手操作失败，请重试。');
    return data as T;
  } catch (error) {
    if (error instanceof TypeError || (error instanceof DOMException && error.name === 'AbortError'))
      throw new Error('无法连接本地音频助手。请运行助手，并允许浏览器访问本地网络。');
    throw error;
  } finally { window.clearTimeout(timer); }
}
export function stopHelperOnPageExit(session: string) {
  const token = helperToken();
  if (!token) return;
  void fetch(`${AUDIO_HELPER}/stop`, {
    method: 'POST', keepalive: true,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ session }), credentials: 'omit', cache: 'no-store',
  }).catch(() => undefined);
}
export async function pairHelper(code: string) {
  const result = await helperRequest<{ token: string }>('pair', { code: code.trim() });
  localStorage.setItem(TOKEN_KEY, result.token);
  window.dispatchEvent(new Event('music-party-local-paired'));
}

let localPairing: Promise<boolean> | undefined;
export function acceptLocalDesktopPairing(): Promise<boolean> {
  if (typeof window === 'undefined' || window.location.origin !== 'http://127.0.0.1:5000') return Promise.resolve(false);
  if (localPairing) return localPairing;
  const fragment = new URLSearchParams(window.location.hash.slice(1));
  const ticket = fragment.get('mp-local-pair');
  if (!ticket || !/^[A-F0-9]{64}$/.test(ticket)) return Promise.resolve(false);
  // URL fragments are not sent to the room server. Remove it before any navigation or sharing.
  fragment.delete('mp-local-pair');
  const remaining = fragment.toString();
  window.history.replaceState(window.history.state, '', window.location.pathname + window.location.search + (remaining ? '#' + remaining : ''));
  localPairing = (async () => {
    const result = await helperRequest<{ token: string }>('local-pair', { ticket });
    localStorage.setItem(TOKEN_KEY, result.token);
    await helperRequest('local-ready', {});
    window.dispatchEvent(new Event('music-party-local-paired'));
    return true;
  })();
  return localPairing;
}

export function readMpvPreferences(): MpvPreferences {
  try {
    const data = JSON.parse(localStorage.getItem('music-party.mpv-settings') ?? '{}');
    return { device: typeof data.device === 'string' ? data.device : 'auto', exclusive: data.exclusive !== false,
      volume: typeof data.volume === 'number' && Number.isFinite(data.volume) ? Math.max(0, Math.min(100, data.volume)) : 100 };
  } catch { return { device: 'auto', exclusive: true, volume: 100 }; }
}
export function saveMpvPreferences(preferences: MpvPreferences) {
  try { localStorage.setItem('music-party.mpv-settings', JSON.stringify(preferences)); } catch { }
}
