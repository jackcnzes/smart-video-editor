import { describe, expect, it } from "vitest";
import {
  addMusic,
  addOverlay,
  audioUrlError,
  musicPlaying,
  overlaysAt,
  parseTracks,
  placeOverlay,
  trimMusic,
  type Tracks,
} from "./tracks";

const music = {
  id: "song-1",
  name: "bed.wav",
  path: "/music/bed.wav",
  durationMs: 4000,
  originUrl: null,
};

const sticker = {
  id: "sticker-1",
  name: "mark.png",
  path: "/stickers/mark.png",
  kind: "image" as const,
  width: 160,
  height: 90,
  durationMs: 0,
};

const empty: Tracks = { musicAssets: [], music: [], overlayAssets: [], overlays: [] };

describe("music and stickers", () => {
  it("places imported music at the start and reuses the same file", () => {
    const project = addMusic(empty, music, "m1");
    expect(project.music[0]).toMatchObject({ inMs: 0, outMs: 4000, timelineInMs: 0, gain: 1 });
    const again = addMusic(project, { ...music, id: "other" }, "m2");
    expect(again.musicAssets).toHaveLength(1);
    expect(again.music).toHaveLength(2);
  });

  it("rejects a music link that is not https", () => {
    expect(audioUrlError("http://cdn.example/a.mp3")).toMatch(/https/);
    expect(audioUrlError("https://cdn.example/a.mp3")).toBeNull();
    expect(() => addMusic(empty, { ...music, originUrl: "http://cdn.example/a.mp3" }, "m1")).toThrow(/https/);
  });

  it("trims music, moves it, and maps playback into the source", () => {
    let project = addMusic(empty, music, "m1");
    project = trimMusic(project, "m1", { inMs: 500, outMs: 2500, timelineInMs: 1000, gain: 0.5 });
    expect(project.music[0]).toMatchObject({ inMs: 500, outMs: 2500, timelineInMs: 1000, gain: 0.5 });
    expect(musicPlaying(project.music[0], 1000)).toBe(500);
    expect(musicPlaying(project.music[0], 999)).toBeNull();
    expect(musicPlaying(project.music[0], 3000)).toBeNull();
  });

  it("places a sticker in the middle and a gif for its own duration", () => {
    let project = addOverlay(empty, sticker, "o1");
    expect(project.overlays[0]).toMatchObject({ timelineInMs: 0, durationMs: 2000, x: 0.25, y: 0.25, w: 0.5, h: 0.5 });
    project = placeOverlay(project, "o1", { x: 0, y: 0, w: 0.2, h: 0.2, timelineInMs: 400 });
    expect(project.overlays[0]).toMatchObject({ x: 0, y: 0, w: 0.2, h: 0.2, timelineInMs: 400 });
    const gif = addOverlay(empty, { ...sticker, id: "gif-1", kind: "gif", path: "/a.gif", durationMs: 800 }, "g1");
    expect(gif.overlays[0].durationMs).toBe(800);
    expect(overlaysAt(project.overlays, 400)).toHaveLength(1);
    expect(overlaysAt(project.overlays, 399)).toHaveLength(0);
  });

  it("loads a phase 2 project that has no music or stickers", () => {
    expect(parseTracks({})).toEqual(empty);
    const parsed = parseTracks({
      musicAssets: [music],
      music: [{ id: "m1", assetId: "song-1", inMs: 0, outMs: 4000, timelineInMs: 0, gain: 1 }],
      overlayAssets: [sticker],
      overlays: [{ id: "o1", assetId: "sticker-1", timelineInMs: 0, durationMs: 2000, x: 0.25, y: 0.25, w: 0.5, h: 0.5 }],
    });
    expect(parsed.music).toHaveLength(1);
    expect(parsed.overlays).toHaveLength(1);
  });
});
