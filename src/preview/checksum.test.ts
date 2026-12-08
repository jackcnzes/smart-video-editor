import { describe, expect, it } from "vitest";
import { frameChecksum } from "./checksum";

describe("frameChecksum", () => {
  it("matches a vertically flipped buffer when the origin is flipped", () => {
    const width = 16;
    const height = 16;
    const top = new Uint8Array(width * height * 4);
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const index = (y * width + x) * 4;
        top[index] = y * 10 + x;
        top[index + 1] = 20 + x;
        top[index + 2] = 40 + y;
        top[index + 3] = 255;
      }
    }
    const bottom = new Uint8Array(top.length);
    for (let y = 0; y < height; y += 1) {
      bottom.set(top.subarray(y * width * 4, (y + 1) * width * 4), (height - 1 - y) * width * 4);
    }
    const fromTop = frameChecksum(top, width, height, "top");
    const fromBottom = frameChecksum(bottom, width, height, "bottom");
    expect(fromBottom).toBe(fromTop);
    top[0] = 255;
    expect(frameChecksum(top, width, height, "top")).not.toBe(fromTop);
  });
});
