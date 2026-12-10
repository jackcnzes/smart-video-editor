import { plainFinish } from "./finish";
import { isEffect, type Effect, type Zoom } from "./picture";
import { MIN_CLIP_MS, type Clip, type Project } from "./timeline";

export type CutClip = {
  assetId: string;
  inMs: number;
  outMs: number;
  effect: Effect;
  zoom: Zoom | null;
};

export type CutDecision = {
  summary: string;
  clips: CutClip[];
};

export function cutPrompt(project: Project, goal: string): string {
  const assets = project.assets.map(
    (asset) => `素材 id=${asset.id} name=${asset.name.replace(/\s+/g, "_")} durationMs=${asset.durationMs}`,
  );
  const clips = project.clips.map(
    (clip) => `片段 assetId=${clip.assetId} inMs=${clip.inMs} outMs=${clip.outMs} effect=${clip.effect}`,
  );
  return [
    "请只返回一个 JSON 对象，不要写解释。",
    '{"summary":"一句话","clips":[{"assetId":"素材id","inMs":0,"outMs":1000,"effect":"none","zoom":null}]}',
    "effect 只能是 none、dim、mono、warm。zoom 为 null，或 {x,y,w,h}，取值 0 到 1，宽和高至少 0.05。",
    "只能使用下面列出的素材编号。入点和出点是整数毫秒，出点减入点至少 100，并且不能超过素材时长。",
    "clips 的数组顺序就是新时间线的顺序。",
    "",
    ...assets,
    ...clips,
    "",
    `目标：${goal.trim()}`,
  ].join("\n");
}

export function extractDecision(content: string): CutDecision {
  const trimmed = content.trim().replace(/^```(?:json)?/i, "").replace(/```$/i, "").trim();
  const start = trimmed.indexOf("{");
  const end = trimmed.lastIndexOf("}");
  if (start < 0 || end <= start) throw new Error("模型没有返回剪辑决定");
  let value: unknown;
  try {
    value = JSON.parse(trimmed.slice(start, end + 1));
  } catch {
    throw new Error("模型返回的不是 JSON");
  }
  if (!isRecord(value)) throw new Error("模型返回的不是剪辑决定");
  const summary = typeof value.summary === "string" ? value.summary.trim() : "";
  if (summary.length === 0 || summary.length > 400) throw new Error("模型没有说明这版粗剪");
  if (!Array.isArray(value.clips) || value.clips.length === 0 || value.clips.length > 40) {
    throw new Error("模型没有给出可用的片段");
  }
  return {
    summary,
    clips: value.clips.map(parseCutClip),
  };
}

export function applyDecision(project: Project, decision: CutDecision, newId: (index: number) => string): Project {
  const taken = new Set<string>([
    ...project.music.map((clip) => clip.id),
    ...project.overlays.map((clip) => clip.id),
  ]);
  const clips: Clip[] = decision.clips.map((item, index) => {
    const asset = project.assets.find((candidate) => candidate.id === item.assetId);
    if (!asset) throw new Error("粗剪引用了不存在的素材");
    if (item.inMs < 0 || item.outMs > asset.durationMs || item.outMs - item.inMs < MIN_CLIP_MS) {
      throw new Error("粗剪的入点或出点无效");
    }
    const id = newId(index);
    if (!id || taken.has(id)) throw new Error("粗剪片段编号重复");
    taken.add(id);
    return {
      id,
      assetId: asset.id,
      inMs: item.inMs,
      outMs: item.outMs,
      zoom: item.zoom,
      effect: item.effect,
      ...plainFinish(),
    };
  });
  return { ...project, clips };
}

function parseCutClip(value: unknown): CutClip {
  if (!isRecord(value)) throw new Error("粗剪片段格式不对");
  const effect = value.effect === undefined || value.effect === null ? "none" : value.effect;
  if (typeof effect !== "string" || !isEffect(effect)) throw new Error("粗剪使用了不支持的效果");
  return {
    assetId: requiredString(value.assetId),
    inMs: requiredInt(value.inMs),
    outMs: requiredInt(value.outMs),
    effect,
    zoom: parseZoom(value.zoom),
  };
}

function parseZoom(value: unknown): Zoom | null {
  if (value === undefined || value === null) return null;
  if (!isRecord(value)) throw new Error("粗剪的局部放大格式不对");
  const zoom = {
    x: requiredUnit(value.x),
    y: requiredUnit(value.y),
    w: requiredUnit(value.w),
    h: requiredUnit(value.h),
  };
  if (zoom.w < 0.05 || zoom.h < 0.05 || zoom.x + zoom.w > 1.001 || zoom.y + zoom.h > 1.001) {
    throw new Error("粗剪的局部放大超出画面");
  }
  return zoom;
}

function requiredString(value: unknown): string {
  if (typeof value !== "string" || value.trim() === "") throw new Error("粗剪片段格式不对");
  return value;
}

function requiredInt(value: unknown): number {
  if (typeof value !== "number" || !Number.isInteger(value)) throw new Error("粗剪片段格式不对");
  return value;
}

function requiredUnit(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 1) {
    throw new Error("粗剪的局部放大无效");
  }
  return value;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
