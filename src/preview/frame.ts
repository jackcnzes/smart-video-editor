export type DecodedFrame = {
  width: number;
  height: number;
  rgba: Uint8Array;
};

export function parseRgbaFrame(bytes: Uint8Array): DecodedFrame {
  if (bytes.length < 8) throw new Error("画面数据太短");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const width = view.getUint32(0, true);
  const height = view.getUint32(4, true);
  const rgba = bytes.subarray(8);
  if (width === 0 || height === 0 || rgba.length !== width * height * 4) {
    throw new Error(`画面尺寸不匹配 ${width}x${height} (${rgba.length})`);
  }
  return { width, height, rgba: new Uint8Array(rgba) };
}
