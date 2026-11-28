import { getSwatchesSync } from 'colorthief';

export type SceneColors = Record<'light' | 'dark', string[]>;
export type CoverPalette = { ink: string; glow: string; colors: SceneColors };
export function luminance(rgb: number[]) {
  const values = rgb.map(value => { const v = value / 255; return v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4; });
  return values[0] * .2126 + values[1] * .7152 + values[2] * .0722;
}
const hex = (rgb: number[]) => '#' + rgb.map(value => Math.round(value).toString(16).padStart(2, '0')).join('');
export function readableInk(rgb: number[]) {
  let ink = rgb.slice();
  while (luminance(ink) > .06) ink = ink.map(value => value * .94);
  return ink.map(Math.round).join(', ');
}

// OKLCH -> linear sRGB -> sRGB. Lift perceptual lightness without washing the hue into white.
function meshColor(lightness: number, chroma: number, hue: number) {
  const a = chroma * Math.cos(hue * Math.PI / 180), b = chroma * Math.sin(hue * Math.PI / 180);
  const l = (lightness + .3963377774 * a + .2158037573 * b) ** 3;
  const m = (lightness - .1055613458 * a - .0638541728 * b) ** 3;
  const s = (lightness - .0894841775 * a - 1.291485548 * b) ** 3;
  return [4.0767416621 * l - 3.3077115913 * m + .2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - .3413193965 * s,
    -.0041960863 * l - .7034186147 * m + 1.707614701 * s]
    .map(value => 255 * Math.max(0, Math.min(1, value <= .0031308 ? 12.92 * value : 1.055 * value ** (1 / 2.4) - .055)));
}

type Tone = { c: number; h: number };
function tone(color: Tone, lightness: number, maxChroma: number) {
  return hex(meshColor(lightness, Math.min(color.c, maxChroma), color.h || 0));
}

export function coverPalette(source: HTMLCanvasElement): CoverPalette | undefined {
  const roles = getSwatchesSync(source, { colorCount: 24, quality: 1, colorSpace: 'oklch', ignoreWhite: false });
  const accent = roles.Vibrant ?? roles.DarkVibrant ?? roles.LightVibrant ?? roles.Muted ?? roles.DarkMuted ?? roles.LightMuted;
  if (!accent) return;
  const base = (roles.DarkVibrant ?? accent).color.oklch();
  const ribbon = accent.color.oklch();
  const highlight = (roles.LightVibrant ?? accent).color.oklch();
  const rgb = accent.color.array();
  return { ink: readableInk(rgb), glow: rgb.map(Math.round).join(', '), colors: {
    light: [tone(base, .84, .13), tone(base, .76, .17), tone(highlight, .89, .11), tone(ribbon, .78, .18)],
    dark: [tone(base, .23, .10), tone(base, .36, .16), tone(highlight, .29, .10), tone(ribbon, .44, .18)],
  } };
}
