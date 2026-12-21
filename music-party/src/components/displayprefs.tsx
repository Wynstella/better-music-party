import { beatStore } from './trackfx';
import {
  Box,
  Button,
  Flex,
  HStack,
  Slider,
  SliderFilledTrack,
  SliderThumb,
  SliderTrack,
  Stack,
  Switch,
  Text,
} from '@chakra-ui/react';
import { type ReactNode, useRef, useSyncExternalStore } from 'react';

export type DisplayPrefs = {
  lyricSize: number;
  showOriginal: boolean;
  showTranslation: boolean;
  showRoman: boolean;
  lyricOffset: number;
  backgroundIntensity: number;
  backgroundSpeed: number;
  waveform:boolean;
  reactive:boolean;
  animatedCover:boolean;
  leveling:boolean;
  glassBlur: number;
};

export const DEFAULT_DISPLAY_PREFS: DisplayPrefs = {
  lyricSize: 1,
  showOriginal: true,
  showTranslation: true,
  showRoman: false,
  lyricOffset: 0,
  backgroundIntensity: 1,
  backgroundSpeed: 1,
  waveform:false, reactive:false, animatedCover:true, leveling:false,
  glassBlur: 1,
};

const STORAGE_KEY = 'musicparty:display-prefs:v1';

const clamp = (value: number, min: number, max: number, step?: number) => {
  const clamped = Math.min(max, Math.max(min, value));
  if (!step) return clamped;
  return Math.round(clamped / step) * step;
};

const roundTo = (value: number, decimals: number) => {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
};

function sanitizePrefs(raw: unknown): DisplayPrefs {
  if (!raw || typeof raw !== 'object') return DEFAULT_DISPLAY_PREFS;
  const input = raw as Partial<Record<keyof DisplayPrefs, unknown>>;
  const num = (key: keyof DisplayPrefs, fallback: number, min: number, max: number, step: number, decimals: number) => {
    const value = input[key];
    return typeof value === 'number' && Number.isFinite(value)
      ? roundTo(clamp(value, min, max, step), decimals)
      : fallback;
  };
  const bool = (key: keyof DisplayPrefs, fallback: boolean) => {
    const value = input[key];
    return typeof value === 'boolean' ? value : fallback;
  };
  return {
    lyricSize: num('lyricSize', DEFAULT_DISPLAY_PREFS.lyricSize, 0.75, 1.5, 0.05, 2),
    showOriginal: bool('showOriginal', DEFAULT_DISPLAY_PREFS.showOriginal),
    showTranslation: bool('showTranslation', DEFAULT_DISPLAY_PREFS.showTranslation),
    showRoman: bool('showRoman', DEFAULT_DISPLAY_PREFS.showRoman),
    lyricOffset: num('lyricOffset', DEFAULT_DISPLAY_PREFS.lyricOffset, -5, 5, 0.1, 1),
    backgroundIntensity: num('backgroundIntensity', DEFAULT_DISPLAY_PREFS.backgroundIntensity, 0, 1.5, 0.05, 2),
    backgroundSpeed: num('backgroundSpeed', DEFAULT_DISPLAY_PREFS.backgroundSpeed, 0, 2, 0.1, 1),
    waveform:bool('waveform',false), reactive:bool('reactive',false),
    animatedCover:bool('animatedCover',true), leveling:bool('leveling',false),
    glassBlur: num('glassBlur', DEFAULT_DISPLAY_PREFS.glassBlur, 0, 2, 0.05, 2),
  };
}

let cachedPrefs: DisplayPrefs | undefined;
const listeners = new Set<() => void>();

function readStoredPrefs(): DisplayPrefs {
  if (typeof window === 'undefined') return DEFAULT_DISPLAY_PREFS;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_DISPLAY_PREFS;
    return sanitizePrefs(JSON.parse(raw));
  } catch {
    return DEFAULT_DISPLAY_PREFS;
  }
}

function getSnapshot(): DisplayPrefs {
  if (typeof window === 'undefined') return DEFAULT_DISPLAY_PREFS;
  if (!cachedPrefs) cachedPrefs = readStoredPrefs();
  return cachedPrefs;
}

function getServerSnapshot(): DisplayPrefs {
  return DEFAULT_DISPLAY_PREFS;
}

function emitChange() {
  listeners.forEach(listener => listener());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  if (typeof window !== 'undefined' && listeners.size === 1) {
    window.addEventListener('storage', handleStorage);
  }
  return () => {
    listeners.delete(listener);
    if (typeof window !== 'undefined' && listeners.size === 0) {
      window.removeEventListener('storage', handleStorage);
    }
  };
}

function handleStorage(event: StorageEvent) {
  if (event.key !== null && event.key !== STORAGE_KEY) return;
  cachedPrefs = readStoredPrefs();
  emitChange();
}

export function updateDisplayPrefs(patch: Partial<DisplayPrefs>) {
  const next = sanitizePrefs({ ...getSnapshot(), ...patch });
  cachedPrefs = next;
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    } catch {
      // Ignore storage write failures in restricted browsing contexts.
    }
  }
  emitChange();
}

export function resetDisplayPrefs(keys?: (keyof DisplayPrefs)[]) {
  if (!keys) {
    updateDisplayPrefs(DEFAULT_DISPLAY_PREFS);
    return;
  }
  const patch: Partial<DisplayPrefs> = {};
  for (const key of keys) {
    (patch as Record<keyof DisplayPrefs, DisplayPrefs[keyof DisplayPrefs]>)[key] = DEFAULT_DISPLAY_PREFS[key];
  }
  updateDisplayPrefs(patch);
}

/** React hook subscribing to persistent display preferences via external store. */
export function useDisplayPrefs(): DisplayPrefs {
  return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
}

const LYRIC_PREF_KEYS: (keyof DisplayPrefs)[] = [
  'lyricSize',
  'showOriginal',
  'showTranslation',
  'showRoman',
  'lyricOffset',
];

const BACKGROUND_PREF_KEYS: (keyof DisplayPrefs)[] = [
  'backgroundIntensity',
  'backgroundSpeed',
  'glassBlur','reactive','animatedCover',
];

function hasCustomValues(prefs: DisplayPrefs, keys: (keyof DisplayPrefs)[]) {
  return keys.some(key => prefs[key] !== DEFAULT_DISPLAY_PREFS[key]);
}

function SliderRow({
  label,
  valueText,
  value,
  min,
  max,
  step,
  onChange,
  extra,
}: {
  label: string;
  valueText: string;
  value: number;
  min: number;
  max: number;
  step: number;
  onChange: (value: number) => void;
  extra?: ReactNode;
}) {
  return (
    <Box>
      <Flex align="center" justify="space-between" mb={1} gap={2}>
        <Text fontSize="xs" fontWeight="medium">{label}</Text>
        <HStack spacing={2}>
          {extra}
          <Text fontSize="xs" color="gray.500" minW="48px" textAlign="right" style={{fontVariantNumeric:'tabular-nums'}}>
            {valueText}
          </Text>
        </HStack>
      </Flex>
      <Slider
        aria-label={label}
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={onChange}
        focusThumbOnChange={false}
        size="sm"
        colorScheme="teal"
      >
        <SliderTrack>
          <SliderFilledTrack />
        </SliderTrack>
        <SliderThumb />
      </Slider>
    </Box>
  );
}

function SwitchRow({
  label,
  checked,
  onChange,
}: {
  label: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <Flex align="center" justify="space-between">
      <Text fontSize="xs">{label}</Text>
      <Switch
        size="sm"
        colorScheme="teal"
        aria-label={label}
        isChecked={checked}
        onChange={event => onChange(event.target.checked)}
      />
    </Flex>
  );
}

function formatOffsetLabel(offset: number) {
  if (offset === 0) return '0.0 秒';
  return offset > 0 ? `提前 ${offset.toFixed(1)} 秒` : `延后 ${Math.abs(offset).toFixed(1)} 秒`;
}

export function LyricSettings() {
  const prefs = useDisplayPrefs();
  const dirty = hasCustomValues(prefs, LYRIC_PREF_KEYS);
  const nudge = (delta: number) => updateDisplayPrefs({ lyricOffset: roundTo(prefs.lyricOffset + delta, 1) });

  return (
    <Stack spacing={3}>
      <Flex align="center" justify="space-between">
        <Text fontSize="sm" fontWeight="semibold">歌词显示</Text>
        <Button size="xs" variant="ghost" isDisabled={!dirty} onClick={() => resetDisplayPrefs(LYRIC_PREF_KEYS)}>
          恢复默认
        </Button>
      </Flex>

      <SliderRow
        label="歌词字号"
        valueText={`${Math.round(prefs.lyricSize * 100)}%`}
        value={prefs.lyricSize}
        min={0.75}
        max={1.5}
        step={0.05}
        onChange={lyricSize => updateDisplayPrefs({ lyricSize })}
      />

      <Stack spacing={2}>
        <SwitchRow
          label="显示原文"
          checked={prefs.showOriginal}
          onChange={showOriginal => updateDisplayPrefs({ showOriginal })}
        />
        <SwitchRow
          label="显示翻译"
          checked={prefs.showTranslation}
          onChange={showTranslation => updateDisplayPrefs({ showTranslation })}
        />
        <SwitchRow
          label="显示罗马音"
          checked={prefs.showRoman}
          onChange={showRoman => updateDisplayPrefs({ showRoman })}
        />
      </Stack>

      <Stack spacing={1.5}>
        <SliderRow
          label="歌词时间偏移"
          valueText={formatOffsetLabel(prefs.lyricOffset)}
          value={prefs.lyricOffset}
          min={-5}
          max={5}
          step={0.1}
          onChange={lyricOffset => updateDisplayPrefs({ lyricOffset })}
        />
        <HStack spacing={1.5} justify="space-between">
          <Button size="xs" variant="outline" aria-label="延后歌词 0.5 秒" onClick={() => nudge(-0.5)}>-0.5s</Button>
          <Button size="xs" variant="outline" aria-label="延后歌词 0.1 秒" onClick={() => nudge(-0.1)}>-0.1s</Button>
          <Button
            size="xs"
            variant="ghost"
            aria-label="重置歌词时间偏移"
            isDisabled={prefs.lyricOffset === 0}
            onClick={() => updateDisplayPrefs({ lyricOffset: 0 })}
          >
            归零
          </Button>
          <Button size="xs" variant="outline" aria-label="提前歌词 0.1 秒" onClick={() => nudge(0.1)}>+0.1s</Button>
          <Button size="xs" variant="outline" aria-label="提前歌词 0.5 秒" onClick={() => nudge(0.5)}>+0.5s</Button>
        </HStack>
      </Stack>
    </Stack>
  );
}

export function SoundExtras() {
  const prefs=useDisplayPrefs();
  return <Stack spacing={3}>
    <SwitchRow label="波形进度条" checked={prefs.waveform} onChange={waveform=>updateDisplayPrefs({waveform})}/>
    <SwitchRow label="浏览器响度均衡" checked={prefs.leveling} onChange={leveling=>updateDisplayPrefs({leveling})}/>
    <Text fontSize="xs">对较响的歌曲适当降低音量，保留 mpv 原始输出。音频分析完成前使用普通进度条和原音量。</Text>
  </Stack>;
}
export function BackgroundSettings() {
  const beat = useSyncExternalStore(beatStore.subscribe,beatStore.read,()=>'等待播放');
  const prefs = useDisplayPrefs();
  const lastSpeedRef = useRef(1);
  if (prefs.backgroundSpeed > 0) lastSpeedRef.current = prefs.backgroundSpeed;
  const dirty = hasCustomValues(prefs, BACKGROUND_PREF_KEYS);
  const frozen = prefs.backgroundSpeed === 0;

  return (
    <Stack spacing={3}>
      <Flex align="center" justify="space-between">
        <Text fontSize="sm" fontWeight="semibold">背景与毛玻璃</Text>
        <Button size="xs" variant="ghost" isDisabled={!dirty} onClick={() => resetDisplayPrefs(BACKGROUND_PREF_KEYS)}>
          恢复默认
        </Button>
      </Flex>

      <SwitchRow label="动态封面" checked={prefs.animatedCover} onChange={animatedCover=>updateDisplayPrefs({animatedCover})}/>
      <SwitchRow label="音乐律动" checked={prefs.reactive} onChange={reactive=>updateDisplayPrefs({reactive})}/>
      <Text fontSize="xs">{prefs.reactive ? '音乐律动 · '+beat : '开启后，封面周围的光晕会随网易云歌曲的低频起伏。'}</Text>
      <SliderRow
        label="背景强度"
        valueText={prefs.backgroundIntensity === 0 ? '关闭' : `${Math.round(prefs.backgroundIntensity * 100)}%`}
        value={prefs.backgroundIntensity}
        min={0}
        max={1.5}
        step={0.05}
        onChange={backgroundIntensity => updateDisplayPrefs({ backgroundIntensity })}
      />

      <SliderRow
        label="背景流动速度"
        valueText={frozen ? '已冻结' : `${prefs.backgroundSpeed.toFixed(1)}x`}
        value={prefs.backgroundSpeed}
        min={0}
        max={2}
        step={0.1}
        onChange={backgroundSpeed => updateDisplayPrefs({ backgroundSpeed })}
        extra={
          <Button
            size="xs"
            variant={frozen ? 'solid' : 'outline'}
            colorScheme="teal"
            onClick={() => updateDisplayPrefs({ backgroundSpeed: frozen ? (lastSpeedRef.current || 1) : 0 })}
          >
            {frozen ? '恢复流动' : '冻结'}
          </Button>
        }
      />

      <SliderRow
        label="毛玻璃模糊"
        valueText={prefs.glassBlur === 0 ? '关闭' : `${Math.round(prefs.glassBlur * 100)}%`}
        value={prefs.glassBlur}
        min={0}
        max={2}
        step={0.05}
        onChange={glassBlur => updateDisplayPrefs({ glassBlur })}
      />
    </Stack>
  );
}
