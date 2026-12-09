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

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sve-e2e-zoom-"));
const sample = path.join(dir, "colors.mp4");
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
    "color=c=red:s=160x180:r=10:d=2",
    "-f",
    "lavfi",
    "-i",
    "color=c=blue:s=160x180:r=10:d=2",
    "-filter_complex",
    "[0:v][1:v]hstack=inputs=2",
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
  await waitFrame(page, (state) => state.status === "ready" && state.checksum !== "" && state.gl === state.checksum);
  const plain = await frameState(page);

  await page.getByTestId("arm-zoom").click();
  const box = await page.getByTestId("preview-canvas").boundingBox();
  if (!box) throw new Error("canvas missing");
  await page.mouse.move(box.x + box.width * 0.62, box.y + box.height * 0.2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.92, box.y + box.height * 0.8, { steps: 8 });
  await page.mouse.up();
  await page.waitForFunction(() => {
    const zoom = document.querySelector("[data-testid=zoom-state]")?.getAttribute("data-zoom") ?? "";
    return zoom.length > 0 && !zoom.startsWith("0,");
  });

  await page.getByTestId("clear-zoom").click();
  await page.waitForFunction(() => document.querySelector("[data-testid=zoom-state]")?.getAttribute("data-zoom") === "");
  await waitFrame(page, (state) => state.checksum === plain.checksum && state.gl === plain.checksum);

  await commitNumber(page, "zoom-x", 50);
  await page.waitForFunction(
    () => document.querySelector("[data-testid=zoom-state]")?.getAttribute("data-zoom") === "0.5,0.25,0.5,0.5",
  );
  const blue = await waitPixel(page, ([red, green, blueChannel]) => blueChannel > red + 40 && blueChannel > green + 20);

  await page.getByTestId("effect").selectOption("mono");
  const gray = await waitPixel(
    page,
    ([red, green, blueChannel]) =>
      Math.abs(red - green) < 18 && Math.abs(green - blueChannel) < 18 && Math.abs(red - blueChannel) < 18 && red > 5,
  );
  await page.getByTestId("effect").selectOption("none");
  await waitPixel(page, ([red, green, blueChannel]) => blueChannel > red + 40 && blueChannel > green + 20);

  await page.getByTestId("export").click();
  await page.waitForFunction(() => (document.querySelector("[data-testid=export-output]")?.getAttribute("data-path") ?? "").endsWith(".mp4"));
  const output = await page.getByTestId("export-output").getAttribute("data-path");
  if (!output || !fs.existsSync(output)) throw new Error(`missing export ${output}`);
  const probed = JSON.parse((await capture("ffprobe", ["-v", "error", "-print_format", "json", "-show_format", "-show_streams", output])).toString("utf8"));
  const duration = Number(probed.format?.duration ?? 0);
  if (!(duration > 0.5)) throw new Error(`export duration ${duration}`);
  const stream = probed.streams?.find((item) => item.codec_type === "video");
  const width = Number(stream?.width);
  const height = Number(stream?.height);
  const raw = await capture("ffmpeg", [
    "-v",
    "error",
    "-ss",
    "0.2",
    "-i",
    output,
    "-frames:v",
    "1",
    "-f",
    "rawvideo",
    "-pix_fmt",
    "rgba",
    "pipe:1",
  ]);
  if (raw.length !== width * height * 4) throw new Error(`export frame bytes ${raw.length}`);
  const exported = averageCenter(raw, width, height);
  if (!(exported[2] > exported[0] + 40 && exported[2] > exported[1] + 20)) {
    throw new Error(`exported frame was not blue: ${exported.join(",")}`);
  }

  console.log(JSON.stringify({ ok: true, sample, output, blue, gray, exported, duration }, null, 2));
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
    sourceMs: el.getAttribute("data-source-ms"),
    checksum: el.getAttribute("data-checksum"),
    gl: el.getAttribute("data-gl-checksum"),
    pixel: el.getAttribute("data-pixel"),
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
