import dynamic from 'next/dynamic';
import { createContext, ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { useColorMode } from '@chakra-ui/react';
import type { SceneColors } from '../utils/covercolor';

const MeshGradient = dynamic(() => import('@paper-design/shaders-react').then(module => module.MeshGradient), { ssr: false });
export const backgroundStyles = ['柔雾', '流光', '涟漪', '绸缎', '云霞'] as const;
type Artwork = { key: string; colors?: SceneColors };
type Scene = Artwork & { variant: number; serial: number };
const ArtworkContext = createContext<(artwork: Artwork) => void>(() => {});
export const useArtworkAtmosphere = () => useContext(ArtworkContext);
const compositions = [
  { distortion: .35, swirl: .25, rotation: 0, scale: 1.15, frame: 19 },
  { distortion: .7, swirl: .45, rotation: 70, scale: .9, frame: 83 },
  { distortion: .55, swirl: .8, rotation: 140, scale: 1.2, frame: 137 },
  { distortion: .85, swirl: .35, rotation: 220, scale: 1.05, frame: 211 },
  { distortion: .45, swirl: .65, rotation: 290, scale: .95, frame: 293 },
];

export function nextBackground(previous: number, random = Math.random()) {
  const choice = Math.min(backgroundStyles.length - 2, Math.max(0, Math.floor(random * (backgroundStyles.length - 1))));
  return choice >= previous ? choice + 1 : choice;
}

function Graphic({ scene, incoming, moving, theme }: { scene: Scene; incoming: boolean; moving: boolean; theme: string }) {
  const { colorMode } = useColorMode();
  const host = useRef<HTMLDivElement>(null);
  const [supported, setSupported] = useState(false);
  const colors = useMemo(() => {
    if (scene.colors) return scene.colors[colorMode];
    const rgb = theme.split(',').map(Number);
    const base = rgb.length === 3 && rgb.every(Number.isFinite) ? rgb : [52, 126, 105];
    const dark = colorMode === 'dark';
    return [.25, .48, .68, .36].map(weight => {
      const rgb = base.map(channel => Math.round(channel * weight + (dark ? 12 : 255) * (1 - weight)));
      return '#' + rgb.map(channel => channel.toString(16).padStart(2, '0')).join('');
    });
  }, [scene.colors, theme, colorMode]);
  useEffect(() => {
    const element = host.current;
    const probe = document.createElement('canvas');
    const context = probe.getContext('webgl2');
    if (context) { setSupported(true); context.getExtension('WEBGL_lose_context')?.loseContext(); }
    // A lost GPU context leaves the CSS scene visible, without affecting playback.
    const lost = (event: Event) => { event.preventDefault(); setSupported(false); };
    element?.addEventListener('webglcontextlost', lost, true);
    return () => element?.removeEventListener('webglcontextlost', lost, true);
  }, []);
  return <div ref={host} className={`ambient-layer${incoming ? ' ambient-incoming' : ''}`}
    data-background-style={backgroundStyles[scene.variant]} data-renderer={supported ? 'paper' : 'css'} data-motion={moving ? 'flow' : 'still'}
    style={{ '--scene-1': colors[0], '--scene-2': colors[1] ?? colors[0], '--scene-3': colors[2] ?? colors[0], '--scene-4': colors[3] ?? colors[1] ?? colors[0], '--scene-rotation': `${compositions[scene.variant].rotation}deg` } as React.CSSProperties}>
    <div className="ambient-fallback" />
    {supported && <MeshGradient className="ambient-mesh" colors={colors} {...compositions[scene.variant]}
      speed={moving ? .055 : 0} grainMixer={0} grainOverlay={.04} minPixelRatio={.5} maxPixelCount={700000} />}
  </div>;
}

export function AtmosphereProvider({ children }: { children: ReactNode }) {
  const [scenes, setScenes] = useState<{ current: Scene; previous?: Scene }>({ current: { key: '', variant: 0, serial: 0 } });
  const [moving, setMoving] = useState(false);
  const [theme, setTheme] = useState('52, 126, 105');
  const setArtwork = useCallback((artwork: Artwork) => {
    setScenes(previous => {
      const current = previous.current;
      if (current.key === artwork.key && current.colors === artwork.colors) return previous;
      return { previous: current, current: { ...artwork, variant: current.key === artwork.key ? current.variant : nextBackground(current.variant), serial: current.serial + 1 } };
    });
  }, []);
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
  useEffect(() => {
    if (!scenes.previous) return;
    const timer = window.setTimeout(() => setScenes(value => ({ current: value.current })), 1300);
    return () => window.clearTimeout(timer);
  }, [scenes.current.serial]);
  return <ArtworkContext.Provider value={setArtwork}>
    <div className="ambient-scene" aria-hidden="true">
      {scenes.previous && <Graphic key={scenes.previous.serial} scene={scenes.previous} incoming={false} moving={false} theme={theme} />}
      <Graphic key={scenes.current.serial} scene={scenes.current} incoming={scenes.current.serial > 0} moving={moving} theme={theme} />
    </div>
    {children}
  </ArtworkContext.Provider>;
}
