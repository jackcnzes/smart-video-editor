import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { open, save } from "@tauri-apps/plugin-dialog";
import { parseRgbaFrame, type DecodedFrame } from "../preview/frame";

export type MediaInfo = {
  durationMs: number;
  width: number;
  height: number;
  frameRate: number;
};

export type BackendStatus = {
  ok: boolean;
  ffmpegPath?: string | null;
  ffprobePath?: string | null;
  ffmpegVersion?: string | null;
  message: string;
};

export function isTauri(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

export async function mediaBackend(): Promise<BackendStatus> {
  if (isTauri()) return invoke<BackendStatus>("media_backend");
  return requestJson<BackendStatus>("/api/health");
}

export async function probeMedia(path: string): Promise<MediaInfo> {
  if (isTauri()) return invoke<MediaInfo>("probe_media", { path });
  return requestJson<MediaInfo>("/api/probe", { path });
}

export async function decodeFrame(path: string, timeMs: number, maxEdge: number): Promise<DecodedFrame> {
  const bytes = isTauri()
    ? await invokeBytes("decode_frame", { path, timeMs, maxEdge })
    : await requestBytes("/api/frame", { path, timeMs, maxEdge });
  return parseRgbaFrame(bytes);
}

export type ExportReport = {
  output: string;
  durationMs: number;
  width: number;
  height: number;
};

export type AudioInfo = { path: string; durationMs: number };
export type StillInfo = { path: string; width: number; height: number; durationMs: number; kind: "image" | "gif" };

export function mediaUrl(path: string): string {
  if (isTauri()) return convertFileSrc(path);
  return `/api/asset?path=${encodeURIComponent(path)}`;
}

export async function probeAudio(path: string): Promise<AudioInfo> {
  if (isTauri()) return invoke<AudioInfo>("probe_audio", { path });
  return requestJson<AudioInfo>("/api/probe-audio", { path });
}

export async function probeStill(path: string): Promise<StillInfo> {
  if (isTauri()) return invoke<StillInfo>("probe_still", { path });
  return requestJson<StillInfo>("/api/probe-still", { path });
}

export async function suggestCut(input: { baseUrl: string; model: string; apiKey: string; prompt: string }): Promise<string> {
  const result = isTauri()
    ? await invoke<{ content: string }>("suggest_cut", input)
    : await requestJson<{ content: string }>("/api/suggest", input);
  if (!result.content) throw new Error("模型没有返回剪辑决定");
  return result.content;
}

export async function fetchRemoteAudio(url: string): Promise<AudioInfo> {
  if (isTauri()) return invoke<AudioInfo>("fetch_remote_audio", { url });
  return requestJson<AudioInfo>("/api/fetch-audio", { url });
}

export async function pickAudios(): Promise<string[]> {
  const selected = await open({
    multiple: true,
    filters: [{ name: "Audio", extensions: ["mp3", "m4a", "wav", "aac", "flac", "ogg"] }],
  });
  if (typeof selected === "string") return [selected];
  if (Array.isArray(selected)) return selected;
  return [];
}

export async function pickStickers(): Promise<string[]> {
  const selected = await open({
    multiple: true,
    filters: [{ name: "Sticker", extensions: ["png", "jpg", "jpeg", "webp", "gif"] }],
  });
  if (typeof selected === "string") return [selected];
  if (Array.isArray(selected)) return selected;
  return [];
}

export async function exportMovie(projectJson: string, output?: string): Promise<ExportReport> {
  if (isTauri()) {
    if (!output) throw new Error("缺少导出路径");
    return invoke<ExportReport>("export_movie", { projectJson, output });
  }
  return requestJson<ExportReport>("/api/export", { projectJson, output });
}

export async function pickExportPath(defaultPath: string): Promise<string | null> {
  const selected = await save({
    defaultPath,
    filters: [{ name: "MP4", extensions: ["mp4"] }],
  });
  return selected ?? null;
}

export async function decodeThumb(path: string, timeMs: number, height: number): Promise<Uint8Array> {
  if (isTauri()) return invokeBytes("decode_thumb", { path, timeMs, height });
  return requestBytes("/api/thumb", { path, timeMs, height });
}

export async function stageLocalFile(file: File): Promise<string> {
  const response = await fetch("/api/stage", {
    method: "POST",
    headers: { "x-filename": file.name },
    body: file,
  });
  if (!response.ok) throw new Error((await response.text()) || "导入失败");
  const payload = (await response.json()) as { path?: string };
  if (!payload.path) throw new Error("导入没有返回路径");
  return payload.path;
}

export async function pickVideos(): Promise<string[]> {
  const selected = await open({
    multiple: true,
    filters: [{ name: "Video", extensions: ["mp4", "mov", "mkv", "webm", "m4v", "avi"] }],
  });
  if (typeof selected === "string") return [selected];
  if (Array.isArray(selected)) return selected;
  return [];
}

export async function pickSavePath(defaultPath: string): Promise<string | null> {
  const selected = await save({
    defaultPath,
    filters: [{ name: "JSON", extensions: ["json"] }],
  });
  return selected ?? null;
}

export async function pickOpenPath(): Promise<string | null> {
  const selected = await open({
    multiple: false,
    filters: [{ name: "JSON", extensions: ["json"] }],
  });
  return typeof selected === "string" ? selected : null;
}

export async function readProjectFile(path: string): Promise<string> {
  return invoke<string>("read_project_file", { path });
}

export async function writeProjectFile(path: string, contents: string): Promise<void> {
  await invoke("write_project_file", { path, contents });
}

export function downloadText(filename: string, contents: string): void {
  const url = URL.createObjectURL(new Blob([contents], { type: "application/json" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}

async function invokeBytes(command: string, args: Record<string, unknown>): Promise<Uint8Array> {
  return asBytes(await invoke<unknown>(command, args));
}

async function requestJson<T>(url: string, body?: unknown): Promise<T> {
  const response = await fetch(url, {
    method: body === undefined ? "GET" : "POST",
    headers: body === undefined ? undefined : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!response.ok) throw new Error((await response.text()) || `${url} 失败`);
  return (await response.json()) as T;
}

async function requestBytes(url: string, body: unknown): Promise<Uint8Array> {
  const response = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!response.ok) throw new Error((await response.text()) || `${url} 失败`);
  return new Uint8Array(await response.arrayBuffer());
}

function asBytes(value: unknown): Uint8Array {
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (ArrayBuffer.isView(value)) {
    return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  }
  if (Array.isArray(value) && value.every((item) => typeof item === "number")) {
    return Uint8Array.from(value);
  }
  throw new Error("无法读取解码结果");
}
