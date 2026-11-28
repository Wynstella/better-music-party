import { Box, Button, ChakraProvider, extendTheme, Flex, Text, useColorMode } from '@chakra-ui/react';
import { createContext, ReactNode, useContext, useEffect, useMemo, useState } from 'react';
import { readableInk } from './utils/covercolor';

const DEFAULT_COLOR = '#347e69';
const STORAGE_KEY = 'music-party.theme-color';
const presets = [
  { name: '松石绿', color: DEFAULT_COLOR }, { name: '海盐蓝', color: '#387db3' },
  { name: '鸢尾紫', color: '#7962b8' }, { name: '落日橘', color: '#b96a39' },
  { name: '玫瑰粉', color: '#b65478' }, { name: '石墨灰', color: '#64717f' },
];
const ThemeColor = createContext({ color: DEFAULT_COLOR, setColor: (_color: string) => {} });
const validColor = (value: string) => /^#[0-9a-f]{6}$/i.test(value);
const rgb = (color: string) => [1, 3, 5].map(start => parseInt(color.slice(start, start + 2), 16));
function mix(color: string, other: number, amount: number) {
  return '#' + rgb(color).map(value => Math.round(value * (1 - amount) + other * amount).toString(16).padStart(2, '0')).join('');
}
function palette(color: string) {
  // Keep labels legible even when a very light custom color is chosen.
  const luminance = rgb(color).reduce((sum, value, index) => sum + value * [.2126, .7152, .0722][index], 0);
  const base = luminance > 145 ? mix(color, 0, 1 - 145 / luminance) : color;
  return { 50: mix(color, 255, .92), 100: mix(color, 255, .81), 200: mix(color, 255, .64),
    300: mix(color, 255, .43), 400: mix(base, 255, .18), 500: base, 600: mix(base, 0, .17),
    700: mix(base, 0, .31), 800: mix(base, 0, .44), 900: mix(base, 0, .58) };
}

export function PartyThemeProvider({ children }: { children: ReactNode }) {
  const [color, setValue] = useState(DEFAULT_COLOR);
  useEffect(() => {
    try { const saved = localStorage.getItem(STORAGE_KEY); if (saved && validColor(saved)) setValue(saved); } catch { }
    const sync = (event: StorageEvent) => { if (event.key === STORAGE_KEY) setValue(event.newValue && validColor(event.newValue) ? event.newValue : DEFAULT_COLOR); };
    window.addEventListener('storage', sync);
    return () => window.removeEventListener('storage', sync);
  }, []);
  const setColor = (value: string) => {
    if (!validColor(value)) return;
    setValue(value);
    try { localStorage.setItem(STORAGE_KEY, value); } catch { }
  };
  const shades = useMemo(() => palette(color), [color]);
  useEffect(() => {
    const root = document.documentElement;
    root.style.setProperty('--theme-rgb', rgb(shades[500]).join(', '));
    root.style.setProperty('--theme-ink-rgb', readableInk(rgb(shades[500])));
    root.style.setProperty('--accent', shades[600]);
    root.style.setProperty('--accent-strong', shades[700]);
    root.style.setProperty('--accent-soft', shades[50]);
    root.style.setProperty('--accent-line', shades[100]);
  }, [shades]);
  const theme = useMemo(() => extendTheme({
    fonts: { heading: '"PingFang SC", "Microsoft YaHei", "Helvetica Neue", sans-serif', body: '"PingFang SC", "Microsoft YaHei", "Helvetica Neue", sans-serif' },
    colors: { teal: shades },
    config: { initialColorMode: 'light', useSystemColorMode: false },
    styles: { global: { body: { bg: 'chakra-body-bg', color: 'chakra-body-text' } } },
    components: {
      Button: { baseStyle: { borderRadius: '12px', fontWeight: 600, transition: 'all 180ms ease', _active: { transform: 'scale(.97)' } },
        variants: { soft: { bg: "var(--accent-soft)", color: "var(--accent)", _hover: { bg: "var(--accent-line)" } } } },
      Input: { baseStyle: { field: { borderRadius: '12px' } } },
      Select: { baseStyle: { field: { borderRadius: '10px' } } },
      Tabs: { baseStyle: { tab: { fontWeight: 600, _focusVisible: { boxShadow: 'outline' } } } },
      Card: { baseStyle: { container: { borderRadius: '20px', border: '1px solid', borderColor: 'gray.100', boxShadow: 'sm' } } },
    },
  }), [shades]);
  return <ThemeColor.Provider value={{ color, setColor }}><ChakraProvider theme={theme}>{children}</ChakraProvider></ThemeColor.Provider>;
}

export function ThemeSettings() {
  const { color, setColor } = useContext(ThemeColor);
  const { colorMode, setColorMode } = useColorMode();
  return <Box>
    <Text fontWeight="600" mb={2}>外观模式</Text>
    <Flex gap={2} mb={5} role="group" aria-label="外观模式">
      {(['light', 'dark'] as const).map(mode => <Button key={mode} size="sm" aria-pressed={colorMode === mode}
        variant={colorMode === mode ? 'solid' : 'outline'} colorScheme={colorMode === mode ? 'teal' : 'gray'}
        onClick={() => setColorMode(mode)}>{mode === 'light' ? '浅色' : '深色'}</Button>)}
    </Flex>
    <Flex align="center" justify="space-between" mb={2}><Text fontWeight="600">主题色</Text>
      <Button size="xs" variant="ghost" onClick={() => setColor(DEFAULT_COLOR)}>恢复默认主题色</Button></Flex>
    <Text fontSize="sm" color="gray.500" mb={4}>为你的音乐客厅选一种颜色，仅影响当前浏览器。</Text>
    <Flex gap={3} wrap="wrap" role="group" aria-label="选择主题色">
      {presets.map(preset => <button type="button" key={preset.color} className="theme-swatch" title={preset.name}
        aria-label={`主题色：${preset.name}`} aria-pressed={color.toLowerCase() === preset.color}
        onClick={() => setColor(preset.color)} style={{ background: preset.color }}>
        {color.toLowerCase() === preset.color && <span aria-hidden="true">✓</span>}
      </button>)}
    </Flex>
    <Flex mt={4} p={3} gap={3} align="center" bg="var(--accent-soft)" borderRadius="12px">
      <input type="color" id="party-theme-color" aria-label="自定义主题色" className="theme-color-input" value={color} onChange={event => setColor(event.target.value)} />
      <Box><Text as="label" htmlFor="party-theme-color" fontSize="sm" fontWeight="600" cursor="pointer">自定义颜色</Text>
        <Text fontSize="xs" color="gray.500" fontFamily="mono">{color.toUpperCase()}</Text></Box>
    </Flex>
  </Box>;
}
