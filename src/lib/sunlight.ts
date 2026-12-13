export interface SunlightEffect {
  x: number;
  y: number;
  angle: number;
  strength: number;
  warmth: number;
  softness: number;
  occlusion: { canvas: HTMLCanvasElement } | null;
}

export const DEFAULT_SUNLIGHT: SunlightEffect = {
  x: 0.12,
  y: 0.13,
  angle: 43,
  strength: 55,
  warmth: 65,
  softness: 65,
  occlusion: null,
};
