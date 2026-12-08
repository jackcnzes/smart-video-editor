import { describe, expect, it } from "vitest";
import { parseRgbaFrame } from "./frame";

describe("parseRgbaFrame", () => {
  it("reads a little-endian size header and the rgba payload", () => {
    const bytes = new Uint8Array(8 + 8);
    const view = new DataView(bytes.buffer);
    view.setUint32(0, 2, true);
    view.setUint32(4, 1, true);
    bytes.set([9, 8, 7, 6, 5, 4, 3, 2], 8);
    const frame = parseRgbaFrame(bytes);
    expect(frame.width).toBe(2);
    expect(frame.height).toBe(1);
    expect(Array.from(frame.rgba)).toEqual([9, 8, 7, 6, 5, 4, 3, 2]);
  });

  it("rejects a payload whose length does not match the header", () => {
    expect(() => parseRgbaFrame(new Uint8Array(10))).toThrow(/不匹配/);
  });
});
