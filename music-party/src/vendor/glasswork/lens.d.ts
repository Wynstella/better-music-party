export type Lens = { supported: boolean; bezel: number; update: (options?: Record<string, unknown>) => void; refresh: () => void; destroy: () => void };
export function liquidGlass(element: HTMLElement, options?: { rim?: number; edge?: number; power?: number; dispersion?: number }): Lens;
export function isLensSupported(): boolean;
