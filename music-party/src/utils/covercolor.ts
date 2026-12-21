
import { getSwatchesSync } from 'colorthief';

export type SceneColors = Record<'light' | 'dark', string[]>;
export type CoverPalette = { ink: string; glow: string; colors: SceneColors };

const linearChannel = (value: number) => {
  const srgb = value / 255;
  return srgb <= .04045 ? srgb / 12.92 : ((srgb + .055) / 1.055) ** 2.4;
};

export function luminance(rgb: number[]) {
  const [r, g, b] = rgb.map(linearChannel);
  return r * .2126 + g * .7152 + b * .0722;
}

function rgbToOklch(rgb: number[]) {
  const r = linearChannel(rgb[0]), g = linearChannel(rgb[1]), b = linearChannel(rgb[2]);
  const l = Math.cbrt(.4122214708 * r + .5363325363 * g + .0514459929 * b);
  const m = Math.cbrt(.2119034982 * r + .6806995451 * g + .1073969566 * b);
  const s = Math.cbrt(.0883024619 * r + .2817188376 * g + .6299787005 * b);
  const L = .2104542553 * l + .793617785 * m - .0040720468 * s;
  const a = 1.9779984951 * l - 2.428592205 * m + .4505937099 * s;
  const bTone = .0259040371 * l + .7827717662 * m - .808675766 * s;
  return { L, c: Math.hypot(a, bTone), h: (Math.atan2(bTone, a) * 180 / Math.PI + 360) % 360 };
}

function oklchToRgb(lightness: number, chroma: number, hue: number) {
  const angle = (hue || 0) * Math.PI / 180;
  const a = chroma * Math.cos(angle), b = chroma * Math.sin(angle);
  const l = (lightness + .3963377774 * a + .2158037573 * b) ** 3;
  const m = (lightness - .1055613458 * a - .0638541728 * b) ** 3;
  const s = (lightness - .0894841775 * a - 1.291485548 * b) ** 3;
  const channels = [4.0767416621 * l - 3.3077115913 * m + .2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - .3413193965 * s,
    -.0041960863 * l - .7034186147 * m + 1.707614701 * s];
  return channels.map(value => {
    const srgb = value <= .0031308 ? 12.92 * value : 1.055 * value ** (1 / 2.4) - .055;
    return Math.round(255 * Math.max(0, Math.min(1, srgb)));
  });
}

export function readableInk(rgb: number[]) {
  const { c, h } = rgbToOklch(rgb);
  const vividChroma = c < .015 ? c : Math.min(.23, c * 1.4);
  let lo = .14, hi = .75;
  for (let i = 0; i < 16; i++) {
    const mid = (lo + hi) / 2;
    if (luminance(oklchToRgb(mid, vividChroma, h)) > .072) hi = mid;
    else lo = mid;
  }
  return oklchToRgb(lo, vividChroma, h).join(', ');
}

type Tone = { c: number; h: number };

function tone(color: Tone, lightness: number, maxChroma: number) {
  const chroma = Math.min(color.c, maxChroma);
  return '#' + oklchToRgb(lightness, chroma, color.h).map(value => value.toString(16).padStart(2, '0')).join('');
}

function boostTone(color: Tone, factor: number, max = .26): Tone {
  return color.c < .015 ? color : { ...color, c: Math.min(max, color.c * factor) };
}

function mixTone(base: Tone, accent: Tone, weight: number): Tone {
  const first = (base.h || 0) * Math.PI / 180;
  const second = (accent.h || 0) * Math.PI / 180;
  const a = (1 - weight) * base.c * Math.cos(first) + weight * accent.c * Math.cos(second);
  const b = (1 - weight) * base.c * Math.sin(first) + weight * accent.c * Math.sin(second);
  return { c: Math.hypot(a, b), h: (Math.atan2(b, a) * 180 / Math.PI + 360) % 360 };
}

function sampleStats({ width, height, data }: ImageData) {
  const stride = Math.max(1, Math.floor(Math.max(width, height) / 96));
  const histogram = new Uint32Array(64);
  let count = 0, chroma = 0;
  for (let y = 0; y < height; y += stride) {
    for (let x = 0; x < width; x += stride) {
      const index = (y * width + x) * 4;
      if (data[index + 3] < 128) continue;
      const r = linearChannel(data[index]), g = linearChannel(data[index + 1]), b = linearChannel(data[index + 2]);
      const l = Math.cbrt(.4122214708 * r + .5363325363 * g + .0514459929 * b);
      const m = Math.cbrt(.2119034982 * r + .6806995451 * g + .1073969566 * b);
      const s = Math.cbrt(.0883024619 * r + .2817188376 * g + .6299787005 * b);
      const L = .2104542553 * l + .793617785 * m - .0040720468 * s;
      const a = 1.9779984951 * l - 2.428592205 * m + .4505937099 * s;
      const bTone = .0259040371 * l + .7827717662 * m - .808675766 * s;
      histogram[Math.min(63, Math.max(0, Math.floor(L * 64)))]++;
      chroma += Math.hypot(a, bTone);
      count++;
    }
  }
  if (!count) return;
  const quantile = (p: number) => {
    const target = p * count;
    for (let index = 0, seen = 0; index < histogram.length; index++) {
      const bin = histogram[index];
      if (seen + bin >= target) return (index + (target - seen) / bin) / histogram.length;
      seen += bin;
    }
    return 1;
  };
  return { median: quantile(.5), spread: quantile(.9) - quantile(.1), chroma: chroma / count };
}

export function coverPalette(source: HTMLCanvasElement): CoverPalette | undefined {
  const context = source.width && source.height ? source.getContext('2d') : null;
  if (!context) return;
  let pixels: ImageData;
  try { pixels = context.getImageData(0, 0, source.width, source.height); }
  catch { return; }
  const stats = sampleStats(pixels);
  if (!stats) return;
  const roles = getSwatchesSync(pixels, { colorCount: 24, quality: 1, colorSpace: 'oklch', ignoreWhite: false });
  const swatches = [roles.Vibrant, roles.DarkVibrant, roles.LightVibrant, roles.Muted, roles.DarkMuted, roles.LightMuted]
    .filter((value): value is NonNullable<typeof value> => Boolean(value));
  const accent = swatches[0];
  if (!accent) return;
  const dominant = swatches.reduce((best, value) => value.color.population > best.color.population ? value : best, accent);
  const population = swatches.reduce((total, value) => total + value.color.population, 0);
  const base = dominant.color.oklch();
  const hueDistance = (a: number, b: number) => {
    const d = Math.abs((a || 0) - (b || 0)) % 360;
    return d > 180 ? 360 - d : d;
  };
  const secondary = swatches
    .filter(value => value !== dominant)
    .reduce<typeof accent | undefined>((best, value) => {
      const score = value.color.population * (.35 + hueDistance(value.color.oklch().h, base.h) / 150);
      const bestScore = best ? best.color.population * (.35 + hueDistance(best.color.oklch().h, base.h) / 150) : -1;
      return score > bestScore ? value : best;
    }, undefined);
  const secondaryTone = secondary
    ? secondary.color.oklch()
    : (base.c >= .02 ? { c: base.c, h: ((base.h || 0) + 26) % 360 } : base);
  const bright = base.c < .045 ? roles.LightMuted ?? roles.LightVibrant : roles.LightVibrant ?? roles.LightMuted;
  const accentOklch = accent.color.oklch();
  const accentWeight = population ? Math.min(1, Math.max(.55, accent.color.population / population * 2.8)) : .65;
  const scene = [
    boostTone(base, 1.25),
    boostTone(secondaryTone, 1.3),
    boostTone((bright ?? dominant).color.oklch(), 1.2),
    mixTone(boostTone(base, 1.2), boostTone(accentOklch, 1.35), accentWeight),
  ];
  const chromaCap = stats.chroma < .016 ? stats.chroma * .5 : stats.chroma * 2.15;
  const contrast = Math.min(1, stats.spread / .65);

  // Carry the cover's tone through each theme's readable lightness range.
  const ramp = (min: number, max: number, maxSpan: number, order: number[], caps: number[]) => {
    const span = .085 + (maxSpan - .085) * contrast;
    const floor = min + (max - min - span) * stats.median;
    return scene.map((color, index) => tone(color, floor + order[index] * span, Math.min(caps[index], chromaCap)));
  };

  const glowOklch = boostTone(accentOklch, 1.32, .26);
  const glowL = glowOklch.c < .015 ? Math.min(.78, Math.max(.52, accentOklch.l)) : Math.min(.74, Math.max(.56, accentOklch.l));
  const glowRgb = oklchToRgb(glowL, glowOklch.c, glowOklch.h);
  return { ink: readableInk(glowRgb), glow: glowRgb.join(', '), colors: {
    light: ramp(.66, .95, .245, [.62, 0, 1, .28], [.17, .22, .14, .24]),
    dark: ramp(.15, .56, .31, [0, .62, .29, 1], [.14, .20, .14, .24]),
  } };
}
