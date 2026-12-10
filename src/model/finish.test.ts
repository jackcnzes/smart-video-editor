import { describe, expect, it } from "vitest";
import { addSubtitle, parseSubtitles, setGrade } from "./finish";
import { emptyProject, importMedia, parseProject, type Asset } from "./timeline";

const asset: Asset = {
  id: "asset-1",
  name: "interview.mp4",
  path: "/videos/interview.mp4",
  durationMs: 4000,
  width: 320,
  height: 180,
  frameRate: 10,
};

describe("finishing tools", () => {
  it("stores a grade and a subtitle, and still opens a project that has neither", () => {
    const project = importMedia(emptyProject(), asset, "clip-1");
    const graded = setGrade(project, "clip-1", { brightness: -0.4, contrast: 1, saturation: 1 });
    expect(graded.clips[0].grade).toEqual({ brightness: -0.4, contrast: 1, saturation: 1 });
    const withCaption = addSubtitle(graded, { id: "sub-1", text: "你好", timelineInMs: 0, durationMs: 2000 });
    expect(withCaption.subtitles[0].text).toBe("你好");
    expect(parseSubtitles(undefined)).toEqual([]);
    const raw = JSON.stringify({
      version: 1,
      name: "旧工程",
      assets: [asset],
      clips: [{ id: "clip-1", assetId: "asset-1", inMs: 0, outMs: 4000 }],
    });
    expect(parseProject(raw).subtitles).toEqual([]);
    expect(parseProject(raw).clips[0].transition).toBe("cut");
  });
});
