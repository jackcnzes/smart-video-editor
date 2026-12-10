import { isTransition, type Grade, type Keyframe, type Transition, type Zoom } from "./picture";
import type { Project } from "./timeline";

export type Subtitle = {
  id: string;
  text: string;
  timelineInMs: number;
  durationMs: number;
};

export function plainFinish(): {
  transition: Transition;
  transitionMs: number;
  grade: Grade | null;
  keyframes: Keyframe[];
} {
  return { transition: "cut", transitionMs: 400, grade: null, keyframes: [] };
}

export function setTransition<T extends Project>(project: T, clipId: string, transition: Transition, transitionMs: number): T {
  return updateClip(project, clipId, (clip) => ({
    ...clip,
    transition,
    transitionMs: clampInt(transitionMs, 100, 2000),
  }));
}

export function setGrade<T extends Project>(project: T, clipId: string, grade: Grade | null): T {
  return updateClip(project, clipId, (clip) => ({ ...clip, grade: grade ? normalizeGrade(grade) : null }));
}

export function addKeyframe<T extends Project>(project: T, clipId: string, timeMs: number, zoom: Zoom | null): T {
  return updateClip(project, clipId, (clip) => {
    const at = clampInt(timeMs, 0, Math.max(0, clip.outMs - clip.inMs));
    const keyframes = clip.keyframes.filter((item) => item.timeMs !== at);
    keyframes.push({ timeMs: at, zoom });
    keyframes.sort((left, right) => left.timeMs - right.timeMs);
    if (keyframes.length > 12) throw new Error("关键帧太多");
    return { ...clip, keyframes };
  });
}

export function clearKeyframes<T extends Project>(project: T, clipId: string): T {
  return updateClip(project, clipId, (clip) => ({ ...clip, keyframes: [] }));
}

export function addSubtitle<T extends Project>(project: T, subtitle: Subtitle): T {
  const text = subtitle.text.trim();
  if (!subtitle.id || text.length === 0 || text.length > 80) throw new Error("字幕内容无效");
  if (subtitle.timelineInMs < 0 || subtitle.durationMs < 200 || subtitle.durationMs > 20_000) throw new Error("字幕时间无效");
  if (taken(project, subtitle.id)) throw new Error("字幕编号重复");
  return { ...project, subtitles: [...project.subtitles, { ...subtitle, text }] };
}

export function deleteSubtitle<T extends Project>(project: T, subtitleId: string): T {
  if (!project.subtitles.some((item) => item.id === subtitleId)) throw new Error("找不到字幕");
  return { ...project, subtitles: project.subtitles.filter((item) => item.id !== subtitleId) };
}

export function subtitlesAt(subtitles: Subtitle[], timeMs: number): Subtitle[] {
  return subtitles.filter((item) => timeMs >= item.timelineInMs && timeMs < item.timelineInMs + item.durationMs);
}

export function parseSubtitles(value: unknown): Subtitle[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new Error("字幕格式不对");
  const subtitles = value.map(parseSubtitle);
  if (new Set(subtitles.map((item) => item.id)).size !== subtitles.length) throw new Error("字幕编号重复");
  return subtitles;
}

export function parseTransition(value: unknown): Transition {
  if (value === undefined || value === null) return "cut";
  if (typeof value !== "string" || !isTransition(value)) throw new Error("不支持的转场");
  return value;
}

export function parseTransitionMs(value: unknown): number {
  if (value === undefined || value === null) return 400;
  if (typeof value !== "number" || !Number.isInteger(value)) throw new Error("转场时长无效");
  return clampInt(value, 100, 2000);
}

export function parseGrade(value: unknown): Grade | null {
  if (value === undefined || value === null) return null;
  if (!isRecord(value)) throw new Error("调色格式不对");
  return normalizeGrade({
    brightness: requiredRange(value.brightness, -1, 1, "亮度"),
    contrast: requiredRange(value.contrast, 0, 2, "对比度"),
    saturation: requiredRange(value.saturation, 0, 2, "饱和度"),
  });
}

export function parseKeyframes(value: unknown, parseZoom: (zoom: unknown) => Zoom | null): Keyframe[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.length > 12) throw new Error("关键帧格式不对");
  const keyframes = value.map((item) => {
    if (!isRecord(item)) throw new Error("关键帧格式不对");
    if (typeof item.timeMs !== "number" || !Number.isInteger(item.timeMs) || item.timeMs < 0) {
      throw new Error("关键帧时间无效");
    }
    return { timeMs: item.timeMs, zoom: parseZoom(item.zoom) };
  });
  keyframes.sort((left, right) => left.timeMs - right.timeMs);
  return keyframes;
}

function parseSubtitle(value: unknown): Subtitle {
  if (!isRecord(value)) throw new Error("字幕格式不对");
  const text = typeof value.text === "string" ? value.text.trim() : "";
  if (typeof value.id !== "string" || value.id.trim() === "" || text.length === 0 || text.length > 80) {
    throw new Error("字幕内容无效");
  }
  if (typeof value.timelineInMs !== "number" || !Number.isInteger(value.timelineInMs) || value.timelineInMs < 0) {
    throw new Error("字幕时间无效");
  }
  if (typeof value.durationMs !== "number" || !Number.isInteger(value.durationMs)) throw new Error("字幕时间无效");
  return {
    id: value.id,
    text,
    timelineInMs: value.timelineInMs,
    durationMs: clampInt(value.durationMs, 200, 20_000),
  };
}

function updateClip<T extends Project>(project: T, clipId: string, edit: (clip: T["clips"][number]) => T["clips"][number]): T {
  const index = project.clips.findIndex((clip) => clip.id === clipId);
  if (index < 0) throw new Error("找不到片段");
  const clips = project.clips.slice();
  clips[index] = edit(clips[index]);
  return { ...project, clips };
}

function normalizeGrade(grade: Grade): Grade | null {
  const next = {
    brightness: round3(clamp(grade.brightness, -1, 1)),
    contrast: round3(clamp(grade.contrast, 0, 2)),
    saturation: round3(clamp(grade.saturation, 0, 2)),
  };
  if (next.brightness === 0 && next.contrast === 1 && next.saturation === 1) return null;
  return next;
}

function taken(project: Project, id: string): boolean {
  return (
    project.clips.some((clip) => clip.id === id) ||
    project.music.some((clip) => clip.id === id) ||
    project.overlays.some((clip) => clip.id === id) ||
    project.subtitles.some((item) => item.id === id)
  );
}

function requiredRange(value: unknown, min: number, max: number, label: string): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < min || value > max) throw new Error(`${label}无效`);
  return value;
}

function clampInt(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, Math.round(value)));
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
