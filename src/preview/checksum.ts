export function frameChecksum(
  rgba: Uint8Array,
  width: number,
  height: number,
  origin: "top" | "bottom",
): number {
  let sum = 0;
  const step = 8;
  for (let y = 0; y < height; y += step) {
    const srcY = origin === "top" ? y : height - 1 - y;
    for (let x = 0; x < width; x += step) {
      const index = (srcY * width + x) * 4;
      sum = (sum + rgba[index] + rgba[index + 1] * 3 + rgba[index + 2] * 7) >>> 0;
    }
  }
  return sum;
}
