import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const env = {
  ...process.env,
  PATH: `${path.join(os.homedir(), ".cargo", "bin")}:/opt/homebrew/bin:${process.env.PATH ?? ""}`,
};

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sve-e2e-music-"));
const sample = path.join(dir, "blue.mp4");
const sticker = path.join(dir, "red.png");
const tone = path.join(dir, "tone.wav");
let vite;
let browser;
let viteLog = "";

try {
  await run("ffmpeg", [
    "-y",
    "-hide_banner",
    "-loglevel",
    "error",
    "-f",
    "lavfi",
    "-i",
    "color=c=blue:s=320x180:r=10:d=2",
    "-pix_fmt",
    "yuv420p",
    "-c:v",
    "mpeg4",
    "-g",
    "1",
    "-bf",
    "0",
    "-q:v",
    "2",
    sample,
  ]);
  await run("ffmpeg", [
    "-y",
    "-hide_banner",
    "-loglevel",
    "error",
    "-f",
    "lavfi",
    "-i",
    "color=c=red:s=160x90",
    "-frames:v",
    "1",
    sticker,
  ]);
  await run("ffmpeg", [
    "-y",
    "-hide_banner",
    "-loglevel",
    "error",
    "-f",
    "lavfi",
    "-i",
    "sine=frequency=440:sample_rate=48000:duration=2",
    tone,
  ]);
  await run("cargo", ["build", "--manifest-path", "src-tauri/Cargo.toml", "--bin", "sve-media"]);

  const viteBin = path.join(root, "node_modules", "vite", "bin", "vite.js");
  vite = spawn(process.execPath, [viteBin], { cwd: root, env, stdio: ["ignore", "pipe", "pipe"] });
  vite.stdout.on("data", (chunk) => {
    viteLog += chunk.toString();
  });
  vite.stderr.on("data", (chunk) => {
    viteLog += chunk.toString();
  });
  await waitForHttp("http://127.0.0.1:1420/");

  browser = await chromium.launch({ channel: "chrome", headless: true, args: ["--use-gl=angle", "--use-angle=swiftshader"] });
  const page = await browser.newPage();
  page.on("console", (message) => {
    if (message.type() === "error") console.log(`browser: ${message.text()}`);
  });
  await page.goto("http://127.0.0.1:1420/");
  await page.waitForFunction(() => document.querySelector("[data-testid=backend]")?.getAttribute("data-ok") === "true");
  await page.getByTestId("import-file").setInputFiles(sample);
  const plain = await waitFrame(page, (state) => state.status === "ready" && state.checksum !== "" && state.gl === state.checksum);

  await page.getByTestId("music-file").setInputFiles(tone);
  await page.waitForSelector("[data-testid=music-clip]");
  await page.getByTestId("music-clip").click();
  await commitNumber(page, "music-start", 400);
  await page.waitForFunction(() => document.querySelector("[data-testid=music-clip]")?.getAttribute("data-timeline-in") === "400");

  await page.getByTestId("sticker-file").setInputFiles(sticker);
  await page.waitForSelector("[data-testid=overlay-clip]");
  await page.waitForSelector("[data-testid=overlay-preview]");
  const previewSrc = await page.getByTestId("overlay-preview").getAttribute("src");
  if (!previewSrc?.includes("/api/asset")) throw new Error(`overlay preview src ${previewSrc}`);
  await waitFrame(page, (state) => state.checksum === plain.checksum && state.gl === plain.checksum);
  const blue = await waitPixel(page, ([red, , blueChannel]) => blueChannel > red + 40);

  await page.getByTestId("export").click();
  await page.waitForFunction(() => (document.querySelector("[data-testid=export-output]")?.getAttribute("data-path") ?? "").endsWith(".mp4"));
  const output = await page.getByTestId("export-output").getAttribute("data-path");
  if (!output || !fs.existsSync(output)) throw new Error(`missing export ${output}`);
  const probed = JSON.parse((await capture("ffprobe", ["-v", "error", "-print_format", "json", "-show_format", "-show_streams", output])).toString("utf8"));
  const audio = probed.streams?.find((item) => item.codec_type === "audio");
  if (!audio) throw new Error("export has no audio");
  const stream = probed.streams?.find((item) => item.codec_type === "video");
  const width = Number(stream?.width);
  const height = Number(stream?.height);
  const raw = await capture("ffmpeg", ["-v", "error", "-ss", "0.2", "-i", output, "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "rgba", "pipe:1"]);
  if (raw.length !== width * height * 4) throw new Error(`export frame bytes ${raw.length}`);
  const exported = averageCenter(raw, width, height);
  if (!(exported[0] > exported[2] + 40)) throw new Error(`exported frame was not red: ${exported.join(",")}`);

  console.log(JSON.stringify({ ok: true, sample, output, blue, exported, audio: audio.codec_name }, null, 2));
} catch (err) {
  console.error(err instanceof Error ? err.stack ?? err.message : err);
  if (viteLog) console.error(viteLog.slice(-4000));
  process.exitCode = 1;
} finally {
  await browser?.close().catch(() => {});
  if (vite) vite.kill("SIGTERM");
}

function averageCenter(raw, width, height) {
  const x0 = Math.floor(width / 4);
  const x1 = Math.floor((width * 3) / 4);
  const y0 = Math.floor(height / 4);
  const y1 = Math.floor((height * 3) / 4);
  let red = 0;
  let green = 0;
  let blue = 0;
  let count = 0;
  for (let y = y0; y < y1; y += 1) {
    for (let x = x0; x < x1; x += 1) {
      const index = (y * width + x) * 4;
      red += raw[index];
      green += raw[index + 1];
      blue += raw[index + 2];
      count += 1;
    }
  }
  return [Math.round(red / count), Math.round(green / count), Math.round(blue / count)];
}

async function frameState(page) {
  return page.getByTestId("preview-canvas").evaluate((el) => ({
    status: el.getAttribute("data-status"),
    checksum: el.getAttribute("data-checksum"),
    gl: el.getAttribute("data-gl-checksum"),
  }));
}

async function waitFrame(page, predicate) {
  const start = Date.now();
  let last = null;
  while (Date.now() - start < 25000) {
    last = await frameState(page);
    if (predicate(last)) return last;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  const status = await page.getByTestId("status").textContent().catch(() => "");
  throw new Error(`frame timeout ${JSON.stringify(last)} status=${status}`);
}

async function waitPixel(page, predicate) {
  const start = Date.now();
  let last = "";
  while (Date.now() - start < 15000) {
    last = (await page.getByTestId("preview-canvas").getAttribute("data-pixel")) ?? "";
    const parts = last.split(",").map(Number);
    if (parts.length === 3 && parts.every((value) => Number.isFinite(value)) && predicate(parts)) return parts;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  const status = await page.getByTestId("status").textContent().catch(() => "");
  throw new Error(`pixel timeout ${last} status=${status}`);
}

async function commitNumber(page, testId, value) {
  const input = page.getByTestId(testId);
  await input.fill(String(value));
  await input.press("Enter");
}

function run(command, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd: root, env, stdio: "inherit" });
    child.on("error", reject);
    child.on("exit", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`${command} exited ${code}`));
    });
  });
}

function capture(command, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd: root, env });
    const stdout = [];
    const stderr = [];
    child.stdout.on("data", (chunk) => stdout.push(chunk));
    child.stderr.on("data", (chunk) => stderr.push(chunk));
    child.on("error", reject);
    child.on("exit", (code) => {
      if (code === 0) resolve(Buffer.concat(stdout));
      else reject(new Error(Buffer.concat(stderr).toString("utf8").trim() || `${command} exited ${code}`));
    });
  });
}

async function waitForHttp(url) {
  const start = Date.now();
  while (Date.now() - start < 20000) {
    try {
      const response = await fetch(url);
      if (response.ok) return;
    } catch {
      // Vite is still booting.
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error("vite did not start");
}
