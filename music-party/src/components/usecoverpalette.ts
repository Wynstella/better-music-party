import { useEffect, useRef, useState } from 'react';
import { coverPalette, type CoverPalette } from '../utils/covercolor';

const paletteCacheLimit = 32;

function readCoverPalette(image: HTMLImageElement, cover: string, onPalette: (value: CoverPalette) => void) {
  image.crossOrigin = 'anonymous';
  image.onload = () => {
    try {
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 192;
      const context = canvas.getContext('2d');
      if (!context) return;
      context.drawImage(image, 0, 0, canvas.width, canvas.height);
      const value = coverPalette(canvas);
      if (value) onPalette(value);
    } catch { /* Covers without canvas access fall back to the theme. */ }
  };
  image.src = cover;
  return () => { image.onload = null; image.removeAttribute('src'); };
}

function rememberPalette(cache: Map<string, CoverPalette>, cover: string, value: CoverPalette) {
  cache.delete(cover);
  cache.set(cover, value);
  if (cache.size <= paletteCacheLimit) return;
  const oldest = cache.keys().next().value;
  if (oldest !== undefined) cache.delete(oldest);
}

export function useCoverPalette(currentCover?: string, nextCover?: string) {
  const [resolved, setResolved] = useState<{ cover: string; palette: CoverPalette }>();
  const paletteCache = useRef(new Map<string, CoverPalette>());
  const decodedCovers = useRef(new Set<string>());
  const [, refreshDecoded] = useState(0);
  const currentPaletteImage = useRef<HTMLImageElement>();
  const nextPaletteImage = useRef<HTMLImageElement>();

  useEffect(() => {
    const cover = currentCover;
    if (!cover) return;
    const cache = paletteCache.current;
    const cached = cache.get(cover);
    if (cached) { rememberPalette(cache, cover, cached); return; }
    currentPaletteImage.current ??= new window.Image();
    return readCoverPalette(currentPaletteImage.current, cover, value => {
      rememberPalette(cache, cover, value);
      setResolved({ cover, palette: value });
    });
  }, [currentCover]);

  useEffect(() => {
    const cover = nextCover;
    if (!cover || cover === currentCover || paletteCache.current.has(cover)) return;
    const cache = paletteCache.current;
    nextPaletteImage.current ??= new window.Image();
    return readCoverPalette(nextPaletteImage.current, cover, value => rememberPalette(cache, cover, value));
  }, [nextCover, currentCover]);

  useEffect(() => {
    let active = true;
    for (const cover of Array.from(new Set([currentCover, nextCover]))) {
      if (!cover || decodedCovers.current.has(cover)) continue;
      const image = new Image();
      image.src = cover;
      void image.decode().then(() => {
        if (!active) return;
        const cache = decodedCovers.current;
        cache.add(cover);
        const oldest = cache.values().next().value;
        if (cache.size > paletteCacheLimit && oldest !== undefined) cache.delete(oldest);
        refreshDecoded(value => value + 1);
      }, () => undefined);
    }
    return () => { active = false; };
  }, [currentCover, nextCover]);

  return {
    palette: currentCover ? paletteCache.current.get(currentCover) ?? (resolved?.cover === currentCover ? resolved.palette : undefined) : undefined,
    coverReady: Boolean(currentCover && decodedCovers.current.has(currentCover)),
  };
}
