import { describe, expect, it } from "vitest";
import { applyDecision, cutPrompt, extractDecision } from "./decisions";
import { emptyProject, importMedia, type Asset } from "./timeline";

const asset: Asset = {
  id: "asset-1",
  name: "interview.mp4",
  path: "/videos/interview.mp4",
  durationMs: 4000,
  width: 320,
  height: 180,
  frameRate: 10,
};

function project() {
  return importMedia(emptyProject(), asset, "clip-1");
}

describe("model rough cut", () => {
  it("asks for a cut without sending the file path", () => {
    const prompt = cutPrompt(project(), "保留前两秒");
    expect(prompt).toContain("id=asset-1");
    expect(prompt).toContain("durationMs=4000");
    expect(prompt).toContain("目标：保留前两秒");
    expect(prompt).not.toContain("/videos/interview.mp4");
  });

  it("applies a fenced decision and keeps the music tracks", () => {
    const current = project();
    const decision = extractDecision(
      '```json\n{"summary":"只留开头","clips":[{"assetId":"asset-1","inMs":0,"outMs":2000,"effect":"warm","zoom":{"x":0.5,"y":0.25,"w":0.5,"h":0.5}}]}\n```',
    );
    const next = applyDecision(current, decision, (index) => `cut-${index}`);
    expect(decision.summary).toBe("只留开头");
    expect(next.clips).toEqual([
      {
        id: "cut-0",
        assetId: "asset-1",
        inMs: 0,
        outMs: 2000,
        effect: "warm",
        zoom: { x: 0.5, y: 0.25, w: 0.5, h: 0.5 },
        transition: "cut",
        transitionMs: 400,
        grade: null,
        keyframes: [],
      },
    ]);
    expect(next.music).toEqual(current.music);
    expect(next.assets).toEqual(current.assets);
  });

  it("rejects an unknown asset and a zoom that leaves the frame", () => {
    expect(() =>
      applyDecision(project(), extractDecision('{"summary":"坏","clips":[{"assetId":"missing","inMs":0,"outMs":1000}]}'), () => "cut-0"),
    ).toThrow(/不存在/);
    expect(() => extractDecision('{"summary":"坏","clips":[{"assetId":"asset-1","inMs":0,"outMs":1000,"zoom":{"x":0.8,"y":0,"w":0.5,"h":0.5}}]}')).toThrow(
      /超出画面/,
    );
  });
});
