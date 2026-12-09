import { describe, expect, it } from "vitest";
import { fitZoom } from "./picture";

describe("regional zoom", () => {
  it("fits the right half to a square crop that stays on that half", () => {
    expect(fitZoom(0.5, 0, 1, 1)).toEqual({ x: 0.5, y: 0.25, w: 0.5, h: 0.5 });
  });

  it("accepts a drag that starts at the bottom right", () => {
    expect(fitZoom(1, 1, 0.5, 0)).toEqual({ x: 0.5, y: 0.25, w: 0.5, h: 0.5 });
  });

  it("keeps a fitted crop unchanged", () => {
    const fitted = fitZoom(0.5, 0, 1, 1);
    expect(fitZoom(fitted!.x, fitted!.y, fitted!.x + fitted!.w, fitted!.y + fitted!.h)).toEqual(fitted);
  });

  it("rejects a drag that is too small to be a zoom", () => {
    expect(fitZoom(0.1, 0.1, 0.12, 0.4)).toBeNull();
  });
});
