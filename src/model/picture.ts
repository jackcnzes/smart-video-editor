export const EFFECTS = ["none", "dim", "mono", "warm"] as const;

export type Effect = (typeof EFFECTS)[number];

export type Zoom = {
  x: number;
  y: number;
  w: number;
  h: number;
};

export type Grade = {
  brightness: number;
  contrast: number;
  saturation: number;
};

export const IDENTITY_GRADE: Grade = { brightness: 0, contrast: 1, saturation: 1 };

export type Transition = "cut" | "fade" | "dissolve";

export type Keyframe = {
  timeMs: number;
  zoom: Zoom | null;
};

export type PictureView = {
  zoom: Zoom | null;
  effect: Effect;
  grade: Grade;
  fade: number;
};

const MIN_ZOOM = 0.05;

export function isEffect(value: string): value is Effect {
  return (EFFECTS as readonly string[]).includes(value);
}

export function isTransition(value: string): value is Transition {
  return value === "cut" || value === "fade" || value === "dissolve";
}

export function isIdentityGrade(grade: Grade | null): boolean {
  if (!grade) return true;
  return grade.brightness === 0 && grade.contrast === 1 && grade.saturation === 1;
}

const FULL_ZOOM: Zoom = { x: 0, y: 0, w: 1, h: 1 };

export function zoomAt(base: Zoom | null, keyframes: Keyframe[], localMs: number): Zoom | null {
  if (keyframes.length === 0) return base;
  const points = keyframes.slice().sort((left, right) => left.timeMs - right.timeMs);
  if (localMs <= points[0].timeMs) return points[0].zoom;
  const last = points[points.length - 1];
  if (localMs >= last.timeMs) return last.zoom;
  let index = 1;
  while (index < points.length && points[index].timeMs < localMs) index += 1;
  const left = points[index - 1];
  const right = points[index];
  const span = right.timeMs - left.timeMs;
  const t = span <= 0 ? 1 : (localMs - left.timeMs) / span;
  const from = left.zoom ?? FULL_ZOOM;
  const to = right.zoom ?? FULL_ZOOM;
  const zoom = {
    x: round4(from.x + (to.x - from.x) * t),
    y: round4(from.y + (to.y - from.y) * t),
    w: round4(from.w + (to.w - from.w) * t),
    h: round4(from.h + (to.h - from.h) * t),
  };
  if (zoom.x === 0 && zoom.y === 0 && zoom.w === 1 && zoom.h === 1) return null;
  return zoom;
}

export function fadeAt(transition: Transition, transitionMs: number, localMs: number, durationMs: number): number {
  if (transition === "cut" || transitionMs <= 0 || durationMs <= 0) return 0;
  const window = Math.min(transitionMs, durationMs);
  if (transition === "fade") {
    if (localMs >= window) return 0;
    return round4(1 - localMs / window);
  }
  const head = localMs < window ? 1 - localMs / window : 0;
  const tailStart = Math.max(0, durationMs - window);
  const tail = localMs > tailStart ? (localMs - tailStart) / window : 0;
  return round4(Math.min(1, Math.max(head, tail)));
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
