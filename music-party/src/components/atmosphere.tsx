import dynamic from 'next/dynamic';
import { createContext, ReactNode, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { useColorMode } from '@chakra-ui/react';
import { useDisplayPrefs } from './displayprefs';
import type { SceneColors } from '../utils/covercolor';

const MeshGradient = dynamic(() => import('@paper-design/shaders-react').then(module => module.MeshGradient), { ssr: false });
type Artwork = { colors?: SceneColors; beginsAt: number; endsAt: number };
type ShaderElement = HTMLDivElement & { paperShaderMount?: { getCurrentFrame: () => number; setFrame: (frame: number) => void; setUniforms: (values: { u_colors: number[][] }) => void } };
const ArtworkContext = createContext<(artwork: Artwork) => void>(() => {});
export const SceneCovered = createContext<(covered: boolean) => void>(() => {});
export const useArtworkAtmosphere = () => useContext(ArtworkContext);
let confirmedWebGL = false;
const composition = { distortion: .48, swirl: .32, rotation: 12, scale: 1.08, frame: 19 };
const sceneColorProperties = ['--scene-1', '--scene-2', '--scene-3', '--scene-4'];
const toRgb = (color: string) => [1, 3, 5].map(index => Number.parseInt(color.slice(index, index + 2), 16));

function Graphic({
  artwork,
  moving,
  covered,
  theme,
  intensity,
  speedScale,
}: {
  artwork?: Artwork;
  moving: boolean;
  covered: boolean;
  theme: string;
  intensity: number;
  speedScale: number;
}) {
  const { colorMode } = useColorMode();
  const host = useRef<HTMLDivElement>(null);
  const [supported, setSupported] = useState(false);
  const colors = useMemo(() => {
    if (artwork?.colors) return artwork.colors[colorMode];
    const rgb = theme.split(',').map(Number);
    const base = rgb.length === 3 && rgb.every(Number.isFinite) ? rgb : [36, 153, 122];
    const dark = colorMode === 'dark';
    const slots = dark ? [.22, .48, .76, .36] : [.24, .56, .84, .42];
    const shifts = [0, 14, -12, 22];
    return slots.map((weight, index) => {
      const shifted = base.map((channel, i) => Math.max(0, Math.min(255, channel + (i === index % 3 ? shifts[index] : -shifts[index] * 0.4))));
      const mixed = shifted.map(channel => Math.round(channel * weight + (dark ? 14 : 255) * (1 - weight)));
      return '#' + mixed.map(channel => channel.toString(16).padStart(2, '0')).join('');
    });
  }, [artwork, theme, colorMode]);
  const [settledColors, setSettledColors] = useState(colors);
  const visibleColors = useRef(colors.map(toRgb));
  const previousMode = useRef(colorMode);
  useEffect(() => {
    const element = host.current;
    if (!confirmedWebGL) {
      const context = document.createElement('canvas').getContext('webgl2');
      confirmedWebGL = Boolean(context);
      context?.getExtension('WEBGL_lose_context')?.loseContext();
    }
    setSupported(confirmedWebGL);
    // A lost GPU context leaves the CSS scene visible, without affecting playback.
    const lost = (event: Event) => { event.preventDefault(); setSupported(false); };
    element?.addEventListener('webglcontextlost', lost, true);
    return () => element?.removeEventListener('webglcontextlost', lost, true);
  }, []);
  useEffect(() => {
    const element = host.current;
    if (!element) return;
    const target = colors.map(toRgb);
    const from = visibleColors.current;
    const changedMode = previousMode.current !== colorMode;
    previousMode.current = colorMode;
    const start = Math.max(performance.now(), artwork?.beginsAt ?? 0);
    const duration = moving && !changedMode ? Math.max(0, (artwork?.endsAt ?? 0) - start) : 0;
    let shader = element.querySelector<ShaderElement>('.ambient-mesh');
    const paint = (values: number[][]) => {
      visibleColors.current = values;
      values.forEach((channels, index) => element.style.setProperty(sceneColorProperties[index], `rgb(${channels.join(',')})`));
      shader ??= element.querySelector<ShaderElement>('.ambient-mesh');
      shader?.paperShaderMount?.setUniforms({ u_colors: values.map(channels => [...channels.map(channel => channel / 255), 1]) });
    };
    if (!duration || from.every((channels, index) => channels.every((value, channel) => value === target[index][channel]))) {
      paint(target);
      setSettledColors(colors);
      return;
    }
    let frame: number;
    const tick = (now: number) => {
      const progress = Math.max(0, Math.min(1, (now - start) / duration));
      // Ease both ends so the background continues flowing as the palette settles.
      const eased = progress * progress * (3 - 2 * progress);
      paint(from.map((channels, index) => channels.map((value, channel) =>
        value + (target[index][channel] - value) * eased)));
      if (progress < 1) frame = requestAnimationFrame(tick);
      else setSettledColors(colors);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [artwork, colorMode, colors, moving]);

  const flowing = moving && speedScale > 0;
  const shaderSpeed = flowing && !covered ? 0.22 * speedScale : 0;
  // Advance the slow mesh in milliseconds, independent of the panel refresh rate.
  // The library's own animation loop stays off; lyrics and controls use their own clocks.
  useEffect(() => {
    if (!supported || !shaderSpeed || !intensity) return;
    let timer = 0;
    let frame = 0;
    let previous = performance.now();
    const draw = (now: number) => {
      if (document.hidden) return;
      const mesh = host.current?.querySelector<ShaderElement>('.ambient-mesh')?.paperShaderMount;
      const elapsed = Math.max(0, Math.min(200, now - previous));
      previous = now;
      if (mesh) mesh.setFrame(mesh.getCurrentFrame() + elapsed * shaderSpeed);
      const interval = 1000 / (document.hasFocus() ? 24 : 10);
      timer = window.setTimeout(() => { frame = requestAnimationFrame(draw); }, interval - 4);
    };
    const stop = () => {
      clearTimeout(timer);
      cancelAnimationFrame(frame);
    };
    const resume = () => {
      stop();
      previous = performance.now();
      if (!document.hidden) frame = requestAnimationFrame(draw);
    };
    resume();
    document.addEventListener('visibilitychange', resume);
    return () => {
      stop();
      document.removeEventListener('visibilitychange', resume);
    };
  }, [supported, shaderSpeed, intensity]);
  const layerStyle = {
    '--scene-1': settledColors[0],
    '--scene-2': settledColors[1],
    '--scene-3': settledColors[2],
    '--scene-4': settledColors[3],
    '--scene-rotation': `${composition.rotation}deg`,
    ...(intensity < 1 ? { opacity: intensity } : undefined),
    ...(intensity > 1 ? { filter: `saturate(${intensity.toFixed(2)})` } : undefined),
  } as React.CSSProperties;

  return <div ref={host} className="ambient-layer"
    data-background-style="柔雾" data-renderer={supported ? 'paper' : 'css'} data-motion={flowing ? 'flow' : 'still'}
    style={layerStyle}>
    <div className="ambient-fallback" />
    {supported && <MeshGradient className="ambient-mesh" colors={settledColors} {...composition}
      speed={0} grainMixer={.04} grainOverlay={.05} minPixelRatio={.5} maxPixelCount={518400} />}
  </div>;
}

export function AtmosphereProvider({ children }: { children: ReactNode }) {
  const [artwork, setArtwork] = useState<Artwork>();
  const [moving, setMoving] = useState(false);
  const [covered, setCovered] = useState(false);
  const [theme, setTheme] = useState('36, 153, 122');
  const prefs = useDisplayPrefs();
  useEffect(() => {
    const root = document.documentElement;
    root.style.setProperty('--party-blur-scale', String(prefs.glassBlur));
    return () => { root.style.removeProperty('--party-blur-scale'); };
  }, [prefs.glassBlur]);
  useEffect(() => {
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
    const forced = window.matchMedia('(forced-colors: active)');
    const update = () => setMoving(!document.hidden && !reduced.matches && !forced.matches);
    update(); document.addEventListener('visibilitychange', update);
    reduced.addEventListener('change', update); forced.addEventListener('change', update);
    const readTheme = () => setTheme(getComputedStyle(document.documentElement).getPropertyValue('--theme-rgb').trim());
    const observer = new MutationObserver(readTheme);
    readTheme(); observer.observe(document.documentElement, { attributes: true, attributeFilter: ['style'] });
    return () => { document.removeEventListener('visibilitychange', update); reduced.removeEventListener('change', update); forced.removeEventListener('change', update); observer.disconnect(); };
  }, []);
  return <ArtworkContext.Provider value={setArtwork}>
    <div className="ambient-scene" aria-hidden="true">
      <Graphic
        artwork={artwork}
        moving={moving}
        covered={covered}
        theme={theme}
        intensity={prefs.backgroundIntensity}
        speedScale={prefs.backgroundSpeed}
      />
    </div>
    <SceneCovered.Provider value={setCovered}>{children}</SceneCovered.Provider>
  </ArtworkContext.Provider>;
}
