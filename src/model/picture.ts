export const EFFECTS = ["none", "dim", "mono", "warm"] as const;

export type Effect = (typeof EFFECTS)[number];

export type Zoom = {
  x: number;
  y: number;
  w: number;
  h: number;
};

export type PictureView = {
  zoom: Zoom | null;
  effect: Effect;
};

const MIN_ZOOM = 0.05;

export function isEffect(value: string): value is Effect {
  return (EFFECTS as readonly string[]).includes(value);
}

/** Fit a dragged rectangle to the frame aspect. Normalized width equals height, so the crop does not stretch. */
export function fitZoom(x0: number, y0: number, x1: number, y1: number): Zoom | null {
  if (![x0, y0, x1, y1].every((value) => Number.isFinite(value))) return null;
  const left = clamp01(Math.min(x0, x1));
  const right = clamp01(Math.max(x0, x1));
  const top = clamp01(Math.min(y0, y1));
  const bottom = clamp01(Math.max(y0, y1));
  const w = right - left;
  const h = bottom - top;
  const side = Math.min(w, h);
  if (side < MIN_ZOOM) return null;
  const centerX = left + w / 2;
  const centerY = top + h / 2;
  let x = centerX - side / 2;
  let y = centerY - side / 2;
  if (x < 0) x = 0;
  if (y < 0) y = 0;
  if (x + side > 1) x = 1 - side;
  if (y + side > 1) y = 1 - side;
  return { x: round4(x), y: round4(y), w: round4(side), h: round4(side) };
}

function round4(value: number): number {
  return Math.round(value * 10000) / 10000;
}

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}
