import { useEffect } from 'react';
import { isLensSupported, Lens, liquidGlass } from '../vendor/glasswork/lens';

const surfaces = '.surface, .immersive-player, .chakra-modal__content:not(.concert), .daily-playlist';

// Decorate the existing DOM so glass never remounts the player or dialog content.
export function Glasswork() {
  useEffect(() => {
    const lenses = new Map<HTMLElement, Lens>();
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
    const root = document.documentElement;
    root.dataset.glassRefraction = isLensSupported() ? 'svg' : 'frosted';
    const add = (element: HTMLElement) => {
      if (!element.classList.contains('glass')) element.classList.add('glass');
      if (lenses.has(element)) return;
      lenses.set(element, liquidGlass(element, { rim: 20, edge: .78, power: 3, dispersion: .035 }));
    };
    const scan = (node: Element) => {
      if (node instanceof HTMLElement && node.matches(surfaces)) add(node);
      node.querySelectorAll<HTMLElement>(surfaces).forEach(add);
    };
    scan(document.body);
    const observer = new MutationObserver(records => {
      // React may replace className when playback or Chakra state changes.
      // Ignore SVG/style attributes so lens updates cannot feed back into this observer.
      for (const record of records) {
        if (record.type === 'attributes' && record.target instanceof HTMLElement && record.target.matches(surfaces)) add(record.target);
        for (const node of Array.from(record.addedNodes)) if (node instanceof Element) scan(node);
      }
      lenses.forEach((lens, element) => { if (!element.isConnected) { lens.destroy(); lenses.delete(element); } });
    });
    observer.observe(document.body, { childList: true, attributes: true, attributeFilter: ['class'], subtree: true });
    // ResizeObserver in Glasswork handles geometry; no per-frame React updates.
    const motion = () => { root.dataset.reducedMotion = String(reducedMotion.matches); };
    motion(); reducedMotion.addEventListener('change', motion);
    return () => {
      observer.disconnect(); reducedMotion.removeEventListener('change', motion);
      lenses.forEach((lens, element) => { lens.destroy(); element.classList.remove('glass'); delete element.dataset.kind; });
      delete root.dataset.glassRefraction; delete root.dataset.reducedMotion;
    };
  }, []);
  return null;
}
