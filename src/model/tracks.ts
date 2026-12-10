import { MIN_CLIP_MS } from "./timeline";

export type MusicAsset = {
  id: string;
  name: string;
  path: string;
  durationMs: number;
  originUrl: string | null;
};

export type MusicClip = {
  id: string;
  assetId: string;
  inMs: number;
  outMs: number;
  timelineInMs: number;
  gain: number;
};

export type OverlayKind = "image" | "gif";

export type OverlayAsset = {
  id: string;
  name: string;
  path: string;
  kind: OverlayKind;
  width: number;
  height: number;
  durationMs: number;
};

export type OverlayClip = {
  id: string;
  assetId: string;
  timelineInMs: number;
  durationMs: number;
  x: number;
  y: number;
  w: number;
  h: number;
};

export type Tracks = {
  musicAssets: MusicAsset[];
  music: MusicClip[];
  overlayAssets: OverlayAsset[];
  overlays: OverlayClip[];
};

const DEFAULT_OVERLAY_MS = 2000;

export function emptyTracks(): Tracks {
  return { musicAssets: [], music: [], overlays: [], overlayAssets: [] };
}

export function audioUrlError(url: string): string | null {
  const trimmed = url.trim();
  if (trimmed.length < 12 || trimmed.length > 2000) return "音乐链接无效";
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return "音乐链接无效";
  }
  if (parsed.protocol !== "https:") return "第三方音乐只接受 https 链接";
  if (!parsed.hostname) return "音乐链接无效";
  return null;
}

export function addMusic<T extends Tracks>(project: T, asset: MusicAsset, clipId: string): T {
  if (!asset.id || !clipId) throw new Error("缺少音乐编号");
  if (!asset.path || !asset.name) throw new Error("音乐路径无效");
  if (!Number.isFinite(asset.durationMs) || asset.durationMs < MIN_CLIP_MS) throw new Error("音乐太短");
  if (audioUrlError(asset.originUrl ?? "https://example.com/a.mp3") && asset.originUrl) {
    throw new Error(audioUrlError(asset.originUrl) ?? "音乐链接无效");
  }
  const existing = project.musicAssets.find((item) => item.path === asset.path);
  const source = existing ?? normalizeMusic(asset);
  if (!existing && project.musicAssets.some((item) => item.id === asset.id)) throw new Error("音乐编号重复");
  if (taken(project, clipId)) throw new Error("片段编号重复");
  const clip: MusicClip = {
    id: clipId,
    assetId: source.id,
    inMs: 0,
    outMs: Math.round(source.durationMs),
    timelineInMs: 0,
    gain: 1,
  };
  return {
    ...project,
    musicAssets: existing ? project.musicAssets : [...project.musicAssets, source],
    music: [...project.music, clip],
  };
}

export function trimMusic<T extends Tracks>(
  project: T,
  clipId: string,
  patch: { inMs?: number; outMs?: number; timelineInMs?: number; gain?: number },
): T {
  const index = project.music.findIndex((clip) => clip.id === clipId);
  if (index < 0) throw new Error("找不到音乐");
  const clip = project.music[index];
  const asset = project.musicAssets.find((item) => item.id === clip.assetId);
  if (!asset) throw new Error("音乐缺少素材");
  let inMs = patch.inMs === undefined ? clip.inMs : Math.round(patch.inMs);
  let outMs = patch.outMs === undefined ? clip.outMs : Math.round(patch.outMs);
  inMs = clamp(inMs, 0, asset.durationMs - MIN_CLIP_MS);
  outMs = clamp(outMs, inMs + MIN_CLIP_MS, asset.durationMs);
  const timelineInMs = patch.timelineInMs === undefined ? clip.timelineInMs : Math.max(0, Math.round(patch.timelineInMs));
  const gain = patch.gain === undefined ? clip.gain : roundGain(patch.gain);
  const music = project.music.slice();
  music[index] = { ...clip, inMs, outMs, timelineInMs, gain };
  return { ...project, music };
}

export function deleteMusic<T extends Tracks>(project: T, clipId: string): T {
  if (!project.music.some((clip) => clip.id === clipId)) throw new Error("找不到音乐");
  return { ...project, music: project.music.filter((clip) => clip.id !== clipId) };
}

export function addOverlay<T extends Tracks>(project: T, asset: OverlayAsset, clipId: string): T {
  if (!asset.id || !clipId) throw new Error("缺少贴图编号");
  if (!asset.path || !asset.name) throw new Error("贴图路径无效");
  if (asset.kind !== "image" && asset.kind !== "gif") throw new Error("贴图类型无效");
  if (asset.width <= 0 || asset.height <= 0) throw new Error("贴图尺寸无效");
  const existing = project.overlayAssets.find((item) => item.path === asset.path);
  const source = existing ?? {
    ...asset,
    width: Math.round(asset.width),
    height: Math.round(asset.height),
    durationMs: Math.max(0, Math.round(asset.durationMs)),
  };
  if (!existing && project.overlayAssets.some((item) => item.id === asset.id)) throw new Error("贴图编号重复");
  if (taken(project, clipId)) throw new Error("片段编号重复");
  const durationMs = source.durationMs >= MIN_CLIP_MS ? Math.min(source.durationMs, 60 * 60 * 1000) : DEFAULT_OVERLAY_MS;
  const clip: OverlayClip = {
    id: clipId,
    assetId: source.id,
    timelineInMs: 0,
    durationMs,
    x: 0.25,
    y: 0.25,
    w: 0.5,
    h: 0.5,
  };
  return {
    ...project,
    overlayAssets: existing ? project.overlayAssets : [...project.overlayAssets, source],
    overlays: [...project.overlays, clip],
  };
}

export function placeOverlay<T extends Tracks>(
  project: T,
  clipId: string,
  patch: { timelineInMs?: number; durationMs?: number; x?: number; y?: number; w?: number; h?: number },
): T {
  const index = project.overlays.findIndex((clip) => clip.id === clipId);
  if (index < 0) throw new Error("找不到贴图");
  const clip = project.overlays[index];
  const timelineInMs = patch.timelineInMs === undefined ? clip.timelineInMs : Math.max(0, Math.round(patch.timelineInMs));
  const durationMs = patch.durationMs === undefined ? clip.durationMs : Math.max(MIN_CLIP_MS, Math.round(patch.durationMs));
  const next = {
    x: patch.x === undefined ? clip.x : patch.x,
    y: patch.y === undefined ? clip.y : patch.y,
    w: patch.w === undefined ? clip.w : patch.w,
    h: patch.h === undefined ? clip.h : patch.h,
  };
  const box = fitBox(next.x, next.y, next.w, next.h);
  const overlays = project.overlays.slice();
  overlays[index] = { ...clip, timelineInMs, durationMs, ...box };
  return { ...project, overlays };
}

export function deleteOverlay<T extends Tracks>(project: T, clipId: string): T {
  if (!project.overlays.some((clip) => clip.id === clipId)) throw new Error("找不到贴图");
  return { ...project, overlays: project.overlays.filter((clip) => clip.id !== clipId) };
}

export function musicPlaying(clip: MusicClip, timeMs: number): number | null {
  const local = timeMs - clip.timelineInMs;
  if (local < 0 || local >= clip.outMs - clip.inMs) return null;
  return clip.inMs + local;
}

export function overlaysAt(overlays: OverlayClip[], timeMs: number): OverlayClip[] {
  return overlays.filter((clip) => timeMs >= clip.timelineInMs && timeMs < clip.timelineInMs + clip.durationMs);
}

export function parseTracks(value: Record<string, unknown>): Tracks {
  const musicAssets = parseList(value.musicAssets, parseMusicAsset);
  const overlayAssets = parseList(value.overlayAssets, parseOverlayAsset);
  const music = parseList(value.music, (item) => parseMusicClip(item, musicAssets));
  const overlays = parseList(value.overlays, (item) => parseOverlayClip(item, overlayAssets));
  const ids = [...music, ...overlays].map((clip) => clip.id);
  if (new Set(ids).size !== ids.length) throw new Error("片段编号重复");
  return { musicAssets, music, overlayAssets, overlays };
}

function parseList<T>(value: unknown, parse: (item: unknown) => T): T[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new Error("素材轨格式不对");
  return value.map(parse);
}

function parseMusicAsset(value: unknown): MusicAsset {
  if (!isRecord(value)) throw new Error("音乐格式不对");
  const asset: MusicAsset = {
    id: requiredString(value.id, "音乐编号"),
    name: requiredString(value.name, "音乐名称"),
    path: requiredString(value.path, "音乐路径"),
    durationMs: requiredInt(value.durationMs, "音乐时长"),
    originUrl: value.originUrl === undefined || value.originUrl === null ? null : requiredString(value.originUrl, "音乐链接"),
  };
  if (asset.durationMs < MIN_CLIP_MS) throw new Error("音乐太短");
  if (asset.originUrl && audioUrlError(asset.originUrl)) throw new Error("音乐链接无效");
  return asset;
}

function parseMusicClip(value: unknown, assets: MusicAsset[]): MusicClip {
  if (!isRecord(value)) throw new Error("音乐片段格式不对");
  const clip: MusicClip = {
    id: requiredString(value.id, "音乐片段"),
    assetId: requiredString(value.assetId, "音乐素材"),
    inMs: requiredInt(value.inMs, "音乐入点"),
    outMs: requiredInt(value.outMs, "音乐出点"),
    timelineInMs: requiredInt(value.timelineInMs, "音乐起点"),
    gain: requiredGain(value.gain),
  };
  const asset = assets.find((item) => item.id === clip.assetId);
  if (!asset) throw new Error("音乐片段引用了不存在的素材");
  if (clip.timelineInMs < 0 || clip.inMs < 0 || clip.outMs > asset.durationMs || clip.outMs - clip.inMs < MIN_CLIP_MS) {
    throw new Error("音乐片段无效");
  }
  return clip;
}

function parseOverlayAsset(value: unknown): OverlayAsset {
  if (!isRecord(value)) throw new Error("贴图格式不对");
  const kind = value.kind;
  if (kind !== "image" && kind !== "gif") throw new Error("贴图类型无效");
  const asset: OverlayAsset = {
    id: requiredString(value.id, "贴图编号"),
    name: requiredString(value.name, "贴图名称"),
    path: requiredString(value.path, "贴图路径"),
    kind,
    width: requiredInt(value.width, "贴图宽度"),
    height: requiredInt(value.height, "贴图高度"),
    durationMs: requiredInt(value.durationMs, "贴图时长"),
  };
  if (asset.width <= 0 || asset.height <= 0 || asset.durationMs < 0) throw new Error("贴图参数无效");
  return asset;
}

function parseOverlayClip(value: unknown, assets: OverlayAsset[]): OverlayClip {
  if (!isRecord(value)) throw new Error("贴图片段格式不对");
  const clip: OverlayClip = {
    id: requiredString(value.id, "贴图片段"),
    assetId: requiredString(value.assetId, "贴图素材"),
    timelineInMs: requiredInt(value.timelineInMs, "贴图起点"),
    durationMs: requiredInt(value.durationMs, "贴图时长"),
    x: requiredUnit(value.x),
    y: requiredUnit(value.y),
    w: requiredUnit(value.w),
    h: requiredUnit(value.h),
  };
  if (!assets.some((item) => item.id === clip.assetId)) throw new Error("贴图片段引用了不存在的素材");
  if (clip.timelineInMs < 0 || clip.durationMs < MIN_CLIP_MS || clip.w < 0.05 || clip.h < 0.05) {
    throw new Error("贴图片段无效");
  }
  if (clip.x + clip.w > 1.001 || clip.y + clip.h > 1.001) throw new Error("贴图超出画面");
  return clip;
}

function fitBox(x: number, y: number, w: number, h: number): { x: number; y: number; w: number; h: number } {
  if (![x, y, w, h].every((value) => Number.isFinite(value))) throw new Error("贴图位置无效");
  const width = clamp(w, 0.05, 1);
  const height = clamp(h, 0.05, 1);
  return {
    x: round4(clamp(x, 0, 1 - width)),
    y: round4(clamp(y, 0, 1 - height)),
    w: round4(width),
    h: round4(height),
  };
}

function normalizeMusic(asset: MusicAsset): MusicAsset {
  return { ...asset, durationMs: Math.round(asset.durationMs), originUrl: asset.originUrl };
}

function taken(project: Tracks, id: string): boolean {
  return project.music.some((clip) => clip.id === id) || project.overlays.some((clip) => clip.id === id);
}

function roundGain(value: number): number {
  if (!Number.isFinite(value)) throw new Error("音量无效");
  return Math.round(clamp(value, 0, 1) * 100) / 100;
}

function round4(value: number): number {
  return Math.round(value * 10000) / 10000;
}

function requiredGain(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 1) throw new Error("音量无效");
  return value;
}

function requiredUnit(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 1) throw new Error("贴图位置无效");
  return value;
}

function requiredString(value: unknown, label: string): string {
  if (typeof value !== "string" || value.trim() === "") throw new Error(`${label}无效`);
  return value;
}

function requiredInt(value: unknown, label: string): number {
  if (typeof value !== "number" || !Number.isInteger(value)) throw new Error(`${label}无效`);
  return value;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}
