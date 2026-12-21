import { useEffect } from 'react';
import { isLensSupported, Lens, liquidGlass } from '../vendor/glasswork/lens';

const panels = '.open-room-capsule, .room-dock-popover, .chakra-modal__content, .chakra-drawer__content, .room-presence-panel, .room-track-notice';
const buttons = [
  '.open-room-header .room-glass-button', '.open-room-discovery .room-glass-button',
  '.open-room-reactions .reaction-icon', '.open-room-chat-form .room-glass-button', '.room-chat-unread',
].join(', ');
const surfaces = panels + ', ' + buttons;
// Decorate the existing DOM so glass never remounts the player or dialog content.
export function Glasswork() {
  useEffect(() => {
    const lenses = new Map<HTMLElement, Lens>();
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
    const root = document.documentElement;
    root.dataset.glassRefraction = isLensSupported() ? 'svg' : 'frosted';
    const add = (element: HTMLElement) => {
      const button = element.matches(buttons);
      if (button && element.parentElement?.closest(panels)) return;
      if (!element.classList.contains('glass')) element.classList.add('glass');
      // Resizing a capsule or a viewport-sized panel regenerates displacement
      // maps repeatedly. Keep the same frosted material, refract small keys only.
      if (!button || lenses.has(element)) return;
      lenses.set(element, liquidGlass(element, { rim: 12, edge: .72, power: 2.5, dispersion: .025 }));
    };
    const scan = (node: Element) => {
      if (node instanceof HTMLElement && node.matches(surfaces)) add(node);
      node.querySelectorAll<HTMLElement>(surfaces).forEach(add);
    };
    scan(document.body);
    const observer = new MutationObserver(records => {
      // React may replace className when playback or Chakra state changes.
      // Ignore SVG/style attributes so lens updates cannot feed back into this observer.
      let removed = false;
      for (const record of records) {
        if (record.removedNodes.length) removed = true;
        if (record.type === 'attributes' && record.target instanceof HTMLElement && record.target.matches(surfaces)) add(record.target);
        for (const node of Array.from(record.addedNodes)) if (node instanceof HTMLElement) scan(node);
      }
      if (removed) lenses.forEach((lens, element) => { if (!element.isConnected) { lens.destroy(); lenses.delete(element); } });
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
