import {
  parseGrade,
  parseKeyframes,
  parseSubtitles,
  parseTransition,
  parseTransitionMs,
  plainFinish,
  type Subtitle,
} from "./finish";
import { IDENTITY_GRADE, fadeAt, fitZoom, isEffect, zoomAt, type Effect, type Grade, type Keyframe, type PictureView, type Transition, type Zoom } from "./picture";
import { emptyTracks, parseTracks, type MusicAsset, type MusicClip, type OverlayAsset, type OverlayClip } from "./tracks";

export const PROJECT_VERSION = 1;
export const MIN_CLIP_MS = 100;

export type { Effect, Grade, Keyframe, PictureView, Subtitle, Transition, Zoom };

export type Asset = {
  id: string;
  name: string;
  path: string;
  durationMs: number;
  width: number;
  height: number;
  frameRate: number;
};

export type Clip = {
  id: string;
  assetId: string;
  inMs: number;
  outMs: number;
  zoom: Zoom | null;
  effect: Effect;
  transition: Transition;
  transitionMs: number;
  grade: Grade | null;
  keyframes: Keyframe[];
};

export type { MusicAsset, MusicClip, OverlayAsset, OverlayClip };

export type Project = {
  version: typeof PROJECT_VERSION;
  name: string;
  assets: Asset[];
  clips: Clip[];
  musicAssets: MusicAsset[];
  music: MusicClip[];
  overlayAssets: OverlayAsset[];
  overlays: OverlayClip[];
  subtitles: Subtitle[];
};

export type Location = {
  index: number;
  clip: Clip;
  localMs: number;
  sourceMs: number;
};

export function emptyProject(name = "未命名"): Project {
  return { version: PROJECT_VERSION, name, assets: [], clips: [], ...emptyTracks(), subtitles: [] };
}

export function clipDuration(clip: Clip): number {
  return Math.max(0, clip.outMs - clip.inMs);
}

export function totalDuration(clips: Clip[]): number {
  return clips.reduce((sum, clip) => sum + clipDuration(clip), 0);
}

export function locateTime(clips: Clip[], timeMs: number): Location | null {
  if (!Number.isFinite(timeMs) || clips.length === 0) return null;
  const total = totalDuration(clips);
  if (timeMs < 0 || total === 0) return null;
  const atEnd = timeMs >= total;
  const t = atEnd ? total : timeMs;
  let cursor = 0;
  for (let index = 0; index < clips.length; index += 1) {
    const clip = clips[index];
    const duration = clipDuration(clip);
    const next = cursor + duration;
    const isLast = index === clips.length - 1;
    if (t < next || (atEnd && isLast)) {
      const localMs = atEnd && isLast ? duration : t - cursor;
      return { index, clip, localMs, sourceMs: clip.inMs + localMs };
    }
    cursor = next;
  }
  return null;
}

export function importMedia(project: Project, asset: Asset, clipId: string): Project {
  if (!asset.id || !clipId) throw new Error("缺少素材编号");
  if (!asset.path || !asset.name) throw new Error("素材路径无效");
  if (!Number.isFinite(asset.durationMs) || asset.durationMs < MIN_CLIP_MS) {
    throw new Error("视频太短，无法放入时间线");
  }
  const existing = project.assets.find((item) => item.path === asset.path);
  const source = existing ?? asset;
  if (!existing && project.assets.some((item) => item.id === asset.id)) {
    throw new Error("素材编号重复");
  }
  if (project.clips.some((clip) => clip.id === clipId)) throw new Error("片段编号重复");
  const clip: Clip = {
    id: clipId,
    assetId: source.id,
    inMs: 0,
    outMs: Math.round(source.durationMs),
    zoom: null,
    effect: "none",
    ...plainFinish(),
  };
  return {
    ...project,
    assets: existing ? project.assets : [...project.assets, normalizeAsset(asset)],
    clips: [...project.clips, clip],
  };
}

export function trimClip(
  project: Project,
  clipId: string,
  patch: { inMs?: number; outMs?: number },
): Project {
  const index = project.clips.findIndex((clip) => clip.id === clipId);
  if (index < 0) throw new Error("找不到片段");
  const clip = project.clips[index];
  const asset = project.assets.find((item) => item.id === clip.assetId);
  if (!asset) throw new Error("片段缺少素材");
  let inMs = patch.inMs === undefined ? clip.inMs : Math.round(patch.inMs);
  let outMs = patch.outMs === undefined ? clip.outMs : Math.round(patch.outMs);
  inMs = clamp(inMs, 0, asset.durationMs - MIN_CLIP_MS);
  outMs = clamp(outMs, MIN_CLIP_MS, asset.durationMs);
  if (outMs - inMs < MIN_CLIP_MS) {
    if (patch.inMs !== undefined && patch.outMs === undefined) inMs = outMs - MIN_CLIP_MS;
    else outMs = inMs + MIN_CLIP_MS;
  }
  inMs = clamp(inMs, 0, asset.durationMs - MIN_CLIP_MS);
  outMs = clamp(outMs, inMs + MIN_CLIP_MS, asset.durationMs);
  const clips = project.clips.slice();
  clips[index] = { ...clip, inMs, outMs };
  return { ...project, clips };
}

export function setZoom(project: Project, clipId: string, zoom: Zoom | null): Project {
  const index = project.clips.findIndex((clip) => clip.id === clipId);
  if (index < 0) throw new Error("找不到片段");
  const fitted = zoom === null ? null : fitZoom(zoom.x, zoom.y, zoom.x + zoom.w, zoom.y + zoom.h);
  if (zoom !== null && fitted === null) throw new Error("选区太小");
  const clips = project.clips.slice();
  clips[index] = { ...clips[index], zoom: fitted };
  return { ...project, clips };
}

export function setEffect(project: Project, clipId: string, effect: Effect): Project {
  const index = project.clips.findIndex((clip) => clip.id === clipId);
  if (index < 0) throw new Error("找不到片段");
  const clips = project.clips.slice();
  clips[index] = { ...clips[index], effect };
  return { ...project, clips };
}

export function pictureAt(clips: Clip[], timeMs: number): PictureView {
  const located = locateTime(clips, timeMs);
  if (!located) return { zoom: null, effect: "none", grade: IDENTITY_GRADE, fade: 0 };
  return {
    zoom: zoomAt(located.clip.zoom, located.clip.keyframes, located.localMs),
    effect: located.clip.effect,
    grade: located.clip.grade ?? IDENTITY_GRADE,
    fade: fadeAt(located.clip.transition, located.clip.transitionMs, located.localMs, clipDuration(located.clip)),
  };
}

export function splitBlocker(project: Project, timeMs: number): string | null {
  const located = locateTime(project.clips, timeMs);
  if (!located) return "播放头不在片段上";
  const local = Math.round(located.localMs);
  const duration = clipDuration(located.clip);
  if (local < MIN_CLIP_MS || duration - local < MIN_CLIP_MS) {
    return "播放头太靠近片段边缘，无法剪切";
  }
  return null;
}

export function splitAt(project: Project, timeMs: number, rightId: string): Project {
  const blocker = splitBlocker(project, timeMs);
  if (blocker) throw new Error(blocker);
  if (!rightId || project.clips.some((clip) => clip.id === rightId)) {
    throw new Error("剪切后的片段编号无效");
  }
  const located = locateTime(project.clips, timeMs);
  if (!located) throw new Error("播放头不在片段上");
  const local = Math.round(located.localMs);
  const left: Clip = { ...located.clip, outMs: located.clip.inMs + local };
  const right: Clip = { ...located.clip, id: rightId, inMs: located.clip.inMs + local };
  const clips = project.clips.slice();
  clips.splice(located.index, 1, left, right);
  return { ...project, clips };
}

export function moveClip(clips: Clip[], from: number, insertAt: number): Clip[] {
  if (from < 0 || from >= clips.length) return clips;
  const next = clips.slice();
  const [item] = next.splice(from, 1);
  const index = clamp(insertAt, 0, next.length);
  next.splice(index, 0, item);
  return next;
}

export function nudgeClip(clips: Clip[], index: number, direction: -1 | 1): Clip[] {
  if (direction < 0) return moveClip(clips, index, index - 1);
  return moveClip(clips, index, index + 1);
}

export function deleteClip(project: Project, clipId: string): Project {
  if (!project.clips.some((clip) => clip.id === clipId)) throw new Error("找不到片段");
  return { ...project, clips: project.clips.filter((clip) => clip.id !== clipId) };
}

export function serializeProject(project: Project): string {
  return JSON.stringify(project, null, 2);
}

export function parseProject(raw: string): Project {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    throw new Error("工程文件不是 JSON");
  }
  if (!isRecord(value)) throw new Error("工程文件格式不对");
  if (value.version !== PROJECT_VERSION) throw new Error("不支持的工程版本");
  if (typeof value.name !== "string" || value.name.trim() === "") throw new Error("工程缺少名称");
  if (!Array.isArray(value.assets) || !Array.isArray(value.clips)) throw new Error("工程缺少时间线");
  const assets = value.assets.map(parseAsset);
  const ids = new Set(assets.map((asset) => asset.id));
  if (ids.size !== assets.length) throw new Error("素材编号重复");
  const clips = value.clips.map((item) => parseClip(item, assets));
  const clipIds = new Set(clips.map((clip) => clip.id));
  if (clipIds.size !== clips.length) throw new Error("片段编号重复");
  const tracks = parseTracks(value);
  const subtitles = parseSubtitles(value.subtitles);
  const usedIds = new Set<string>(clipIds);
  for (const id of [...tracks.music, ...tracks.overlays, ...subtitles].map((clip) => clip.id)) {
    if (usedIds.has(id)) throw new Error("片段编号重复");
    usedIds.add(id);
  }
  return { version: PROJECT_VERSION, name: value.name, assets, clips, ...tracks, subtitles };
}

function parseAsset(value: unknown): Asset {
  if (!isRecord(value)) throw new Error("素材格式不对");
  const asset: Asset = {
    id: requiredString(value.id, "素材编号"),
    name: requiredString(value.name, "素材名称"),
    path: requiredString(value.path, "素材路径"),
    durationMs: requiredInt(value.durationMs, "素材时长"),
    width: requiredInt(value.width, "素材宽度"),
    height: requiredInt(value.height, "素材高度"),
    frameRate: requiredFinite(value.frameRate, "素材帧率"),
  };
  if (asset.durationMs < MIN_CLIP_MS || asset.width <= 0 || asset.height <= 0) {
    throw new Error("素材参数无效");
  }
  return asset;
}

function parseClip(value: unknown, assets: Asset[]): Clip {
  if (!isRecord(value)) throw new Error("片段格式不对");
  const clip: Clip = {
    id: requiredString(value.id, "片段编号"),
    assetId: requiredString(value.assetId, "片段素材"),
    inMs: requiredInt(value.inMs, "入点"),
    outMs: requiredInt(value.outMs, "出点"),
    zoom: parseZoom(value.zoom),
    effect: parseEffect(value.effect),
    transition: parseTransition(value.transition),
    transitionMs: parseTransitionMs(value.transitionMs),
    grade: parseGrade(value.grade),
    keyframes: parseKeyframes(value.keyframes, parseZoom),
  };
  const asset = assets.find((item) => item.id === clip.assetId);
  if (!asset) throw new Error("片段引用了不存在的素材");
  if (clip.inMs < 0 || clip.outMs > asset.durationMs || clip.outMs - clip.inMs < MIN_CLIP_MS) {
    throw new Error("片段出入点无效");
  }
  return clip;
}

function parseZoom(value: unknown): Zoom | null {
  if (value === undefined || value === null) return null;
  if (!isRecord(value)) throw new Error("局部放大格式不对");
  const zoom: Zoom = {
    x: requiredUnit(value.x),
    y: requiredUnit(value.y),
    w: requiredUnit(value.w),
    h: requiredUnit(value.h),
  };
  if (zoom.w < 0.05 || zoom.h < 0.05 || zoom.x + zoom.w > 1.001 || zoom.y + zoom.h > 1.001) {
    throw new Error("局部放大超出画面");
  }
  return zoom;
}

function parseEffect(value: unknown): Effect {
  if (value === undefined || value === null) return "none";
  if (typeof value !== "string" || !isEffect(value)) throw new Error("不支持的渲染效果");
  return value;
}

function requiredUnit(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 1) {
    throw new Error("局部放大无效");
  }
  return value;
}

function normalizeAsset(asset: Asset): Asset {
  return {
    ...asset,
    durationMs: Math.round(asset.durationMs),
    width: Math.round(asset.width),
    height: Math.round(asset.height),
  };
}

function requiredString(value: unknown, label: string): string {
  if (typeof value !== "string" || value.trim() === "") throw new Error(`${label}无效`);
  return value;
}

function requiredInt(value: unknown, label: string): number {
  if (typeof value !== "number" || !Number.isInteger(value)) throw new Error(`${label}无效`);
  return value;
}

function requiredFinite(value: unknown, label: string): number {
  if (typeof value !== "number" || !Number.isFinite(value)) throw new Error(`${label}无效`);
  return value;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}
