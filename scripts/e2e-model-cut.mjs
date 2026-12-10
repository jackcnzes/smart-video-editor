import { createServer } from "node:http";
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

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sve-e2e-model-"));
const sample = path.join(dir, "clip.mp4");
let vite;
let browser;
let mock;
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
    "-q:v",
    "2",
    sample,
  ]);
  const port = await new Promise((resolve) => {
    mock = createServer((req, res) => {
      const chunks = [];
      req.on("data", (chunk) => chunks.push(chunk));
      req.on("end", () => {
        const body = Buffer.concat(chunks).toString("utf8");
        if (body.includes(sample) || body.includes("/var/")) {
          res.writeHead(400, { "content-type": "application/json" });
          res.end(JSON.stringify({ error: { message: "请求里不该出现文件路径" } }));
          return;
        }
        const found = body.match(/durationMs=(\d+)/);
        const duration = Number(found?.[1] ?? 0);
        const asset = body.match(/素材 id=([^\s]+)/)?.[1];
        if (!asset || duration < 200) {
          res.writeHead(400, { "content-type": "application/json" });
          res.end(JSON.stringify({ error: { message: "没有看到素材" } }));
          return;
        }
        const outMs = Math.max(100, Math.floor(duration / 2));
        const decision = JSON.stringify({
          summary: "只留一半",
          clips: [{ assetId: asset, inMs: 0, outMs, effect: "none", zoom: null }],
        });
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ choices: [{ message: { content: decision } }] }));
      });
    });
    mock.listen(0, "127.0.0.1", () => resolve(mock.address().port));
  });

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
  page.on("console", (message) => {
    if (message.type() === "error") console.log(`browser: ${message.text()}`);
  });
  await page.goto("http://127.0.0.1:1420/");
  await page.waitForFunction(() => document.querySelector("[data-testid=backend]")?.getAttribute("data-ok") === "true");
  await page.getByTestId("import-file").setInputFiles(sample);
  await page.waitForSelector("[data-testid=clip]");
  const before = await page.getByTestId("clip").getAttribute("data-out-ms");

  await page.getByTestId("model-base").fill(`http://127.0.0.1:${port}/v1`);
  await page.getByTestId("model-name").fill("local-model");
  await page.getByTestId("model-key").fill("test-key-123");
  await page.getByTestId("model-goal").fill("只留一半");
  await page.getByTestId("model-cut").click();
  await page.waitForFunction((previous) => {
    const next = document.querySelector("[data-testid=clip]")?.getAttribute("data-out-ms");
    return Boolean(next && previous && Number(next) < Number(previous));
  }, before);
  const after = await page.getByTestId("clip").getAttribute("data-out-ms");
  const note = await page.getByTestId("model-note").textContent();
  if (!note?.includes("只留一半")) throw new Error(`missing summary ${note}`);
  console.log(JSON.stringify({ ok: true, before, after, note }, null, 2));
} catch (err) {
  console.error(err instanceof Error ? err.stack ?? err.message : err);
  if (viteLog) console.error(viteLog.slice(-4000));
  process.exitCode = 1;
} finally {
  await browser?.close().catch(() => {});
  if (vite) vite.kill("SIGTERM");
  mock?.close();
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
