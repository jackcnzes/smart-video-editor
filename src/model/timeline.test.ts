import { describe, expect, it } from "vitest";
import {
  deleteClip,
  emptyProject,
  importMedia,
  locateTime,
  moveClip,
  nudgeClip,
  parseProject,
  serializeProject,
  setEffect,
  setZoom,
  splitAt,
  totalDuration,
  trimClip,
  type Asset,
} from "./timeline";
import { fitZoom } from "./picture";

const asset: Asset = {
  id: "asset-1",
  name: "interview.mp4",
  path: "/videos/interview.mp4",
  durationMs: 4000,
  width: 320,
  height: 180,
  frameRate: 10,
};

function withClip() {
  return importMedia(emptyProject(), asset, "clip-1");
}

describe("timeline rough cut", () => {
  it("imports a video as a full-range clip and reuses the same file", () => {
    const project = withClip();
    expect(project.clips).toEqual([
      {
        id: "clip-1",
        assetId: "asset-1",
        inMs: 0,
        outMs: 4000,
        zoom: null,
        effect: "none",
        transition: "cut",
        transitionMs: 400,
        grade: null,
        keyframes: [],
      },
    ]);
    const again = importMedia(project, { ...asset, id: "other" }, "clip-2");
    expect(again.assets).toHaveLength(1);
    expect(again.clips.map((clip) => clip.id)).toEqual(["clip-1", "clip-2"]);
  });

  it("rejects a video that is too short to trim", () => {
    expect(() => importMedia(emptyProject(), { ...asset, durationMs: 40 }, "clip-1")).toThrow(/太短/);
  });

  it("trims in and out inside the source and keeps the minimum length", () => {
    const trimmed = trimClip(withClip(), "clip-1", { inMs: 500.4, outMs: 2500 });
    expect(trimmed.clips[0]).toMatchObject({ inMs: 500, outMs: 2500 });
    expect(totalDuration(trimmed.clips)).toBe(2000);
    const clamped = trimClip(trimmed, "clip-1", { inMs: 99999 });
    expect(clamped.clips[0].outMs - clamped.clips[0].inMs).toBeGreaterThanOrEqual(100);
    expect(clamped.clips[0].outMs).toBeLessThanOrEqual(4000);
  });

  it("maps the playhead through trims, boundaries, and the end hold", () => {
    let project = withClip();
    project = trimClip(project, "clip-1", { inMs: 400 });
    expect(locateTime(project.clips, 0)).toMatchObject({ sourceMs: 400, localMs: 0 });
    project = splitAt(project, 1000, "clip-2");
    expect(project.clips.map((clip) => [clip.inMs, clip.outMs])).toEqual([
      [400, 1400],
      [1400, 4000],
    ]);
    expect(locateTime(project.clips, 1000)).toMatchObject({ index: 1, sourceMs: 1400 });
    const end = locateTime(project.clips, totalDuration(project.clips));
    expect(end).toMatchObject({ index: 1, sourceMs: 4000 });
    expect(locateTime(project.clips, -1)).toBeNull();
  });

  it("refuses to split on an edge", () => {
    expect(() => splitAt(withClip(), 20, "clip-2")).toThrow(/边缘/);
  });

  it("reorders clips and nudges them earlier or later", () => {
    let project = withClip();
    project = splitAt(project, 2000, "clip-2");
    const reversed = moveClip(project.clips, 1, 0);
    expect(reversed.map((clip) => clip.id)).toEqual(["clip-2", "clip-1"]);
    expect(locateTime(reversed, 0)?.sourceMs).toBe(2000);
    const restored = nudgeClip(reversed, 0, 1);
    expect(restored.map((clip) => clip.id)).toEqual(["clip-1", "clip-2"]);
    expect(nudgeClip(restored, 0, -1).map((clip) => clip.id)).toEqual(["clip-1", "clip-2"]);
  });

  it("deletes a clip and keeps the asset", () => {
    const project = deleteClip(withClip(), "clip-1");
    expect(project.clips).toEqual([]);
    expect(project.assets).toHaveLength(1);
  });

  it("stores a fitted zoom and effect, and a split keeps both", () => {
    const zoom = fitZoom(0.5, 0, 1, 1);
    let project = setEffect(setZoom(withClip(), "clip-1", zoom), "clip-1", "warm");
    expect(project.clips[0].zoom).toEqual(zoom);
    project = splitAt(project, 2000, "clip-2");
    expect(project.clips.every((clip) => clip.effect === "warm" && clip.zoom?.x === 0.5)).toBe(true);
    expect(setZoom(project, "clip-2", null).clips[1].zoom).toBeNull();
    expect(() => setZoom(project, "clip-2", { x: 0, y: 0, w: 0.01, h: 0.01 })).toThrow(/太小/);
  });

  it("loads a phase 1 project that has no zoom or effect", () => {
    const raw = JSON.stringify({
      version: 1,
      name: "旧工程",
      assets: [asset],
      clips: [{ id: "clip-1", assetId: "asset-1", inMs: 0, outMs: 4000 }],
    });
    expect(parseProject(raw).clips[0]).toMatchObject({ zoom: null, effect: "none" });
    const broken = JSON.parse(raw) as { clips: Array<Record<string, unknown>> };
    broken.clips[0].effect = "sparkle";
    expect(() => parseProject(JSON.stringify(broken))).toThrow(/效果/);
  });

  it("round-trips the project file and rejects a bad version", () => {
    const project = trimClip(splitAt(withClip(), 1500, "clip-2"), "clip-2", { outMs: 3000 });
    const parsed = parseProject(serializeProject(project));
    expect(parsed).toEqual(project);
    const broken = JSON.parse(serializeProject(project)) as { version: number };
    broken.version = 2;
    expect(() => parseProject(JSON.stringify(broken))).toThrow(/版本/);
  });
});
