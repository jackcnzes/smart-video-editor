import { spawn } from "node:child_process";
import fs from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Plugin } from "vite";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export function mediaDevApi(): Plugin {
  return {
    name: "sve-media-dev-api",
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const pathname = new URL(req.url ?? "/", "http://127.0.0.1").pathname;
        if (!pathname.startsWith("/api/")) {
          next();
          return;
        }
        void handle(pathname, req, res).catch((err: unknown) => {
          sendText(res, 500, err instanceof Error ? err.message : String(err));
        });
      });
    },
  };
}

async function handle(pathname: string, req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (pathname === "/api/health" && req.method === "GET") {
    await runMedia(res, ["health"], "json");
    return;
  }
  if (pathname === "/api/probe" && req.method === "POST") {
    const body = await readJson(req);
    await runMedia(res, ["probe", "--path", asPath(body.path)], "json");
    return;
  }
  if (pathname === "/api/frame" && req.method === "POST") {
    const body = await readJson(req);
    await runMedia(
      res,
      ["frame", "--path", asPath(body.path), "--time-ms", asInt(body.timeMs), "--max-edge", asInt(body.maxEdge ?? 640)],
      "bin",
    );
    return;
  }
  if (pathname === "/api/thumb" && req.method === "POST") {
    const body = await readJson(req);
    await runMedia(
      res,
      ["thumb", "--path", asPath(body.path), "--time-ms", asInt(body.timeMs), "--height", asInt(body.height ?? 72)],
      "bin",
    );
    return;
  }
  if (pathname === "/api/probe-audio" && req.method === "POST") {
    const body = await readJson(req);
    await runMedia(res, ["probe-audio", "--path", asPath(body.path)], "json");
    return;
  }
  if (pathname === "/api/probe-still" && req.method === "POST") {
    const body = await readJson(req);
    await runMedia(res, ["probe-still", "--path", asPath(body.path)], "json");
    return;
  }
  if (pathname === "/api/suggest" && req.method === "POST") {
    const body = await readJson(req);
    await runMediaStdin(res, ["suggest"], JSON.stringify(body));
    return;
  }
  if (pathname === "/api/fetch-audio" && req.method === "POST") {
    const body = await readJson(req);
    if (typeof body.url !== "string") throw new Error("缺少音乐链接");
    await runMedia(res, ["fetch-audio", "--url", body.url], "json");
    return;
  }
  if (pathname === "/api/asset" && req.method === "GET") {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    streamAsset(url.searchParams.get("path") ?? "", req, res);
    return;
  }
  if (pathname === "/api/export" && req.method === "POST") {
    const body = await readJson(req);
    if (typeof body.projectJson !== "string" || body.projectJson.length === 0) throw new Error("缺少工程");
    const dir = path.join(os.tmpdir(), "smart-video-editor-export");
    fs.mkdirSync(dir, { recursive: true });
    const id = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
    const projectPath = path.join(dir, `${id}.json`);
    const output = typeof body.output === "string" && body.output.length > 0 ? body.output : path.join(dir, `${id}.mp4`);
    fs.writeFileSync(projectPath, body.projectJson);
    await runMedia(res, ["export", "--project", projectPath, "--output", output], "json");
    return;
  }
  if (pathname === "/api/stage" && req.method === "POST") {
    const staged = await stageFile(req);
    sendJson(res, { path: staged });
    return;
  }
  sendText(res, 404, "not found");
}

function mediaBin(): string {
  const name = process.platform === "win32" ? "sve-media.exe" : "sve-media";
  const candidates = [
    process.env.CARGO_TARGET_DIR ? path.join(process.env.CARGO_TARGET_DIR, "debug", name) : "",
    path.join(root, "src-tauri", "target", "debug", name),
  ].filter((candidate) => candidate.length > 0);
  return candidates.find((candidate) => fs.existsSync(candidate)) ?? candidates[candidates.length - 1];
}

function runMediaStdin(res: ServerResponse, args: string[], stdin: string): Promise<void> {
  const bin = mediaBin();
  if (!fs.existsSync(bin)) {
    sendText(res, 503, `找不到解码器 ${bin}。请先 cargo build --manifest-path src-tauri/Cargo.toml --bin sve-media`);
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    const child = spawn(bin, args, { stdio: ["pipe", "pipe", "pipe"] });
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    child.stdout.on("data", (chunk: Buffer) => stdout.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => stderr.push(chunk));
    child.on("error", (err) => {
      sendText(res, 500, err.message);
      resolve();
    });
    child.on("close", (code) => {
      if (code !== 0) {
        sendText(res, 500, Buffer.concat(stderr).toString("utf8").trim() || `解码器退出 ${code}`);
        resolve();
        return;
      }
      res.statusCode = 200;
      res.setHeader("content-type", "application/json");
      res.end(Buffer.concat(stdout));
      resolve();
    });
    child.stdin?.end(stdin);
  });
}

function runMedia(res: ServerResponse, args: string[], kind: "json" | "bin"): Promise<void> {
  const bin = mediaBin();
  if (!fs.existsSync(bin)) {
    sendText(res, 503, `找不到解码器 ${bin}。请先 cargo build --manifest-path src-tauri/Cargo.toml --bin sve-media`);
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    const child = spawn(bin, args, { stdio: ["ignore", "pipe", "pipe"] });
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    child.stdout.on("data", (chunk: Buffer) => stdout.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => stderr.push(chunk));
    child.on("error", (err) => {
      sendText(res, 500, err.message);
      resolve();
    });
    child.on("close", (code) => {
      if (code !== 0) {
        sendText(res, 500, Buffer.concat(stderr).toString("utf8").trim() || `解码器退出 ${code}`);
        resolve();
        return;
      }
      const body = Buffer.concat(stdout);
      res.statusCode = 200;
      res.setHeader("content-type", kind === "json" ? "application/json" : "application/octet-stream");
      res.end(body);
      resolve();
    });
  });
}

const ASSET_TYPES: Record<string, string> = {
  mp3: "audio/mpeg",
  m4a: "audio/mp4",
  wav: "audio/wav",
  aac: "audio/aac",
  flac: "audio/flac",
  ogg: "audio/ogg",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
};

function streamAsset(rawPath: string, req: IncomingMessage, res: ServerResponse): void {
  const ext = path.extname(rawPath).slice(1).toLowerCase();
  const type = ASSET_TYPES[ext];
  if (!type || !rawPath || rawPath.includes("\0")) {
    sendText(res, 400, "不能读取这个素材");
    return;
  }
  if (!fs.existsSync(rawPath) || !fs.statSync(rawPath).isFile()) {
    sendText(res, 404, "找不到素材文件");
    return;
  }
  const stat = fs.statSync(rawPath);
  const range = req.headers.range;
  res.setHeader("accept-ranges", "bytes");
  res.setHeader("content-type", type);
  if (range) {
    const match = /bytes=(\d+)-(\d*)/.exec(range);
    if (!match) {
      sendText(res, 416, "范围无效");
      return;
    }
    const start = Number(match[1]);
    const end = match[2] ? Number(match[2]) : stat.size - 1;
    if (start > end || end >= stat.size) {
      sendText(res, 416, "范围无效");
      return;
    }
    res.statusCode = 206;
    res.setHeader("content-range", `bytes ${start}-${end}/${stat.size}`);
    res.setHeader("content-length", String(end - start + 1));
    fs.createReadStream(rawPath, { start, end }).pipe(res);
    return;
  }
  res.statusCode = 200;
  res.setHeader("content-length", String(stat.size));
  fs.createReadStream(rawPath).pipe(res);
}

function stageFile(req: IncomingMessage): Promise<string> {
  const header = req.headers["x-filename"];
  const raw = Array.isArray(header) ? header[0] : header;
  const base = path.basename(raw || "clip.mp4").replace(/[^A-Za-z0-9._-]/g, "_") || "clip.mp4";
  const dir = path.join(os.tmpdir(), "smart-video-editor-stage");
  fs.mkdirSync(dir, { recursive: true });
  const dest = path.join(dir, `${Date.now()}-${Math.random().toString(16).slice(2)}-${base}`);
  const out = fs.createWriteStream(dest);
  let size = 0;
  return new Promise((resolve, reject) => {
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > 512 * 1024 * 1024) {
        req.destroy();
        out.destroy();
        fs.rmSync(dest, { force: true });
        reject(new Error("文件超过 512MB"));
      }
    });
    req.pipe(out);
    out.on("finish", () => resolve(dest));
    out.on("error", reject);
    req.on("error", reject);
  });
}

function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  return readBody(req, 1024 * 1024).then((body) => {
    const parsed: unknown = JSON.parse(body.toString("utf8"));
    if (typeof parsed !== "object" || parsed === null) throw new Error("请求不是 JSON 对象");
    return parsed as Record<string, unknown>;
  });
}

function readBody(req: IncomingMessage, limit: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > limit) {
        reject(new Error("请求体过大"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

function asPath(value: unknown): string {
  if (typeof value !== "string" || value.length === 0) throw new Error("缺少路径");
  return value;
}

function asInt(value: unknown): string {
  const number = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(number) || number < 0) throw new Error("时间或尺寸无效");
  return String(Math.round(number));
}

function sendText(res: ServerResponse, status: number, message: string): void {
  if (res.writableEnded) return;
  res.statusCode = status;
  res.setHeader("content-type", "text/plain; charset=utf-8");
  res.end(message);
}

function sendJson(res: ServerResponse, value: unknown): void {
  if (res.writableEnded) return;
  res.statusCode = 200;
  res.setHeader("content-type", "application/json");
  res.end(JSON.stringify(value));
}
