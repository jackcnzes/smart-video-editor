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
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sve-e2e-finish-"));
const sample = path.join(dir, "blue.mp4");
let vite;
let browser;
let viteLog = "";

try {
  await run("ffmpeg", [
    "-y", "-hide_banner", "-loglevel", "error",
    "-f", "lavfi", "-i", "color=c=blue:s=320x180:r=10:d=2",
    "-pix_fmt", "yuv420p", "-c:v", "mpeg4", "-g", "1", "-q:v", "2",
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
  browser = await chromium.launch({
    channel: "chrome",
    headless: true,
    timeout: 20000,
    args: ["--use-gl=angle", "--use-angle=swiftshader"],
  });
  const page = await browser.newPage();
  page.setDefaultTimeout(15000);
  await page.goto("http://127.0.0.1:1420/");
  await page.waitForFunction(() => document.querySelector("[data-testid=backend]")?.getAttribute("data-ok") === "true");
  await page.getByTestId("import-file").setInputFiles(sample);
  const plain = await waitFrame(page, (state) => state.status === "ready" && state.checksum !== "" && state.gl === state.checksum);

  await commitNumber(page, "grade-brightness", -40);
  await waitPixel(page, ([, , blue]) => blue < 200);
  await commitNumber(page, "grade-brightness", 0);
  await waitFrame(page, (state) => state.checksum === plain.checksum && state.gl === plain.checksum);

  await page.getByTestId("transition").selectOption("fade");
  await page.getByTestId("keyframe-add").click();
  await page.waitForFunction(() => document.querySelector("[data-testid=keyframe-count]")?.getAttribute("data-count") === "1");

  await page.getByTestId("subtitle-text").fill("HI");
  await page.getByTestId("subtitle-add").click();
  await page.waitForFunction(() => document.querySelector("[data-testid=caption]")?.textContent === "HI");
  console.log(JSON.stringify({ ok: true, checksum: plain.checksum }, null, 2));
} catch (err) {
  console.error(err instanceof Error ? err.stack ?? err.message : err);
  if (viteLog) console.error(viteLog.slice(-4000));
  process.exitCode = 1;
} finally {
  await browser?.close().catch(() => {});
  if (vite) vite.kill("SIGTERM");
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
  throw new Error(`pixel timeout ${last}`);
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
