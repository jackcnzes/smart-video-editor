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

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sve-e2e-"));
const sample = path.join(dir, "sample.mp4");
const savePath = path.join(dir, "project.json");
let vite;
let browser;

try {
  await run("ffmpeg", [
    "-y",
    "-hide_banner",
    "-loglevel",
    "error",
    "-f",
    "lavfi",
    "-i",
    "testsrc=size=320x180:rate=10:duration=4",
    "-pix_fmt",
    "yuv420p",
    "-c:v",
    "mpeg4",
    "-g",
    "1",
    "-bf",
    "0",
    "-q:v",
    "3",
    sample,
  ]);
  await run("cargo", ["build", "--manifest-path", "src-tauri/Cargo.toml", "--bin", "sve-media"]);

  let viteLog = "";
  const viteBin = path.join(root, "node_modules", "vite", "bin", "vite.js");
  vite = spawn(process.execPath, [viteBin], { cwd: root, env, stdio: ["ignore", "pipe", "pipe"] });
  vite.stdout.on("data", (chunk) => {
    viteLog += chunk.toString();
  });
  vite.stderr.on("data", (chunk) => {
    viteLog += chunk.toString();
  });
  try {
    await waitForHttp("http://127.0.0.1:1420/");
  } catch (err) {
    throw new Error(`${err instanceof Error ? err.message : err}\n${viteLog.slice(-2000)}`);
  }

  browser = await chromium.launch({
    channel: "chrome",
    headless: true,
    args: ["--use-angle=metal", "--ignore-gpu-blocklist", "--enable-webgl"],
  });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.on("console", (msg) => {
    if (msg.type() === "error") console.log("browser:", msg.text());
  });
  page.on("pageerror", (err) => console.log("pageerror:", err.message));

  await page.goto("http://127.0.0.1:1420/");
  await page.waitForFunction(() => document.querySelector("[data-testid=backend]")?.getAttribute("data-ok") === "true");
  const webgl = await page.getByTestId("preview-canvas").getAttribute("data-webgl");
  assert(webgl === "2", `preview canvas is not WebGL2 (${webgl})`);

  await page.getByTestId("import-file").setInputFiles(sample);
  await waitFrame(page, (state) => state.status === "ready" && state.checksum !== "" && state.checksum === state.gl);
  const imported = await frameState(page);
  const duration = (await clipRows(page))[0].outMs;
  assert(duration >= 3900 && duration <= 4100, `unexpected duration ${duration}`);
  const checksumA = imported.checksum;

  await page.getByTestId("play").click();
  await page.waitForFunction(() => Number(document.querySelector("[data-testid=timeline]")?.getAttribute("data-playhead-ms")) > 200);
  await page.getByTestId("play").click();
  await commitNumber(page, "playhead-ms", 0);
  await waitFrame(page, (state) => state.status === "ready" && state.checksum === checksumA && state.gl === checksumA);

  const outHandle = page.locator("[data-testid=clip][data-index='0'] [data-testid=trim-out]");
  const outBox = await outHandle.boundingBox();
  if (!outBox) throw new Error("trim handle has no box");
  await page.mouse.move(outBox.x + outBox.width / 2, outBox.y + outBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(outBox.x + outBox.width / 2 - 90, outBox.y + outBox.height / 2, { steps: 10 });
  await page.mouse.up();
  await page.waitForFunction((original) => {
    const clip = document.querySelector("[data-testid=clip]");
    return Number(clip?.getAttribute("data-out-ms")) < original - 300;
  }, duration);
  const trimmedOut = (await clipRows(page))[0].outMs;

  await commitNumber(page, "out-ms", duration);
  await page.waitForFunction((original) => Number(document.querySelector("[data-testid=clip]")?.getAttribute("data-out-ms")) === original, duration);

  await commitNumber(page, "in-ms", 400);
  await waitFrame(page, (state) => state.status === "ready" && state.sourceMs === "400" && state.checksum !== checksumA && state.gl === state.checksum);
  const checksumIn = (await frameState(page)).checksum;
  await commitNumber(page, "in-ms", 0);
  await waitFrame(page, (state) => state.status === "ready" && state.sourceMs === "0" && state.checksum === checksumA && state.gl === checksumA);

  await commitNumber(page, "playhead-ms", 2000);
  await waitFrame(page, (state) => state.status === "ready" && state.sourceMs === "2000" && state.checksum !== checksumA && state.gl === state.checksum);
  const checksumB = (await frameState(page)).checksum;

  await page.getByTestId("split").click();
  await page.waitForFunction(() => document.querySelectorAll("[data-testid=clip]").length === 2);
  let rows = await clipRows(page);
  assert(rows[0].inMs === 0 && rows[0].outMs === 2000, `left clip ${JSON.stringify(rows[0])}`);
  assert(rows[1].inMs === 2000 && rows[1].outMs === duration, `right clip ${JSON.stringify(rows[1])}`);

  await commitNumber(page, "playhead-ms", 0);
  await waitFrame(page, (state) => state.checksum === checksumA && state.gl === checksumA);

  const clip1 = page.locator("[data-testid=clip][data-index='1']");
  const clip0 = page.locator("[data-testid=clip][data-index='0']");
  const box1 = await clip1.boundingBox();
  const box0 = await clip0.boundingBox();
  if (!box1 || !box0) throw new Error("clip boxes missing");
  await page.mouse.move(box1.x + box1.width / 2, box1.y + 36);
  await page.mouse.down();
  await page.mouse.move(box0.x + 16, box0.y + 36, { steps: 16 });
  await page.mouse.up();
  await page.waitForFunction(() => Number(document.querySelector("[data-testid=clip]")?.getAttribute("data-in-ms")) === 2000);
  rows = await clipRows(page);
  assert(rows[0].inMs === 2000 && rows[1].inMs === 0, `reorder failed ${JSON.stringify(rows)}`);
  await commitNumber(page, "playhead-ms", 0);
  await waitFrame(page, (state) => state.sourceMs === "2000" && state.checksum === checksumB && state.gl === checksumB);

  await commitNumber(page, "in-ms", 2400);
  await waitFrame(page, (state) => state.status === "ready" && state.sourceMs === "2400" && state.checksum !== checksumB && state.gl === state.checksum);
  const checksumT = (await frameState(page)).checksum;
  rows = await clipRows(page);
  assert(rows[0].inMs === 2400, `trimmed reorder ${JSON.stringify(rows[0])}`);

  const [download] = await Promise.all([page.waitForEvent("download"), page.getByTestId("save").click()]);
  await download.saveAs(savePath);
  const saved = JSON.parse(fs.readFileSync(savePath, "utf8"));
  assert(saved.version === 1, "project version");
  assert(saved.clips[0].inMs === 2400 && saved.clips[0].outMs === duration, JSON.stringify(saved.clips));
  assert(saved.clips[1].inMs === 0 && saved.clips[1].outMs === 2000, JSON.stringify(saved.clips[1]));

  await page.reload();
  await page.waitForFunction(() => document.querySelector("[data-testid=backend]")?.getAttribute("data-ok") === "true");
  await page.getByTestId("open-file").setInputFiles(savePath);
  await page.waitForFunction(() => document.querySelectorAll("[data-testid=clip]").length === 2);
  await waitFrame(page, (state) => state.status === "ready" && state.sourceMs === "2400" && state.checksum === checksumT && state.gl === checksumT);
  rows = await clipRows(page);
  assert(rows[0].inMs === 2400 && rows[1].outMs === 2000, `reloaded ${JSON.stringify(rows)}`);

  console.log(JSON.stringify({
    ok: true,
    sample,
    duration,
    trimmedOut,
    checksumA,
    checksumIn,
    checksumB,
    checksumT,
    project: savePath,
  }, null, 2));
} finally {
  await browser?.close().catch(() => {});
  if (vite) vite.kill("SIGTERM");
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

async function frameState(page) {
  return page.getByTestId("preview-canvas").evaluate((el) => ({
    status: el.getAttribute("data-status"),
    sourceMs: el.getAttribute("data-source-ms"),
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
  const backend = await page.getByTestId("backend").textContent().catch(() => "");
  throw new Error(`frame timeout ${JSON.stringify(last)} status=${status} backend=${backend}`);
}

async function clipRows(page) {
  const loc = page.getByTestId("clip");
  const count = await loc.count();
  const rows = [];
  for (let index = 0; index < count; index += 1) {
    const item = loc.nth(index);
    rows.push({
      inMs: Number(await item.getAttribute("data-in-ms")),
      outMs: Number(await item.getAttribute("data-out-ms")),
    });
  }
  return rows;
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
