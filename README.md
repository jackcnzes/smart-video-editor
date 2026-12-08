# 智能剪辑 / Smart Video Editor

桌面粗剪工具的第一阶段：导入视频，在时间线上修剪、剪切和排序，并用 WebGL 预览。

Phase 1 of a desktop rough-cut editor: import a video, trim and split clips, reorder them on a timeline, and preview the result.

## 这一阶段 / This phase

- 导入本地视频，读取时长和分辨率。Import a local video and read its duration and resolution.
- 修剪入点、出点，或在播放头处把一个片段切成两段。Trim the in and out points, or split a clip at the playhead.
- 拖动片段，或用前移 / 后移调整顺序。Drag clips, or nudge them earlier or later.
- 预览当前画面。FFmpeg 解码出 RGBA，再上传到 WebGL2 纹理。Preview the current frame. FFmpeg decodes RGBA and the app uploads it to a WebGL2 texture.
- 工程是一份 JSON 时间线。The project file is a JSON timeline.

还没有局部放大、渲染效果、导出、音乐、表情包、GIF，也没有大模型粗剪。

Regional zoom, render effects, export, music, stickers, GIFs, and model rough-cut are not in this phase.

## 环境 / Requirements

- Node.js 20+
- Rust stable，并且 `cargo` 在 PATH 中。Rust stable, with `cargo` on `PATH`.
- FFmpeg 和 ffprobe。macOS 上也会查找 `/opt/homebrew/bin`。FFmpeg and ffprobe. On macOS the app also looks in `/opt/homebrew/bin`.
- 可以用 `FFMPEG_PATH` 和 `FFPROBE_PATH` 指向具体的可执行文件。`FFMPEG_PATH` and `FFPROBE_PATH` can point at the executables.

## 运行 / Run

用 pnpm。当前 npm 10 在这套依赖上会在解析阶段崩溃。

Use pnpm. npm 10 crashes while resolving this dependency tree.

```bash
pnpm install
pnpm tauri dev
```

开发时也可以只开界面。这时 Vite 会调用同一个 Rust 解码器 `sve-media`，所以要先编译它：

For UI development without the desktop shell, Vite calls the same Rust decoder, `sve-media`. Build it first:

```bash
cargo build --manifest-path src-tauri/Cargo.toml --bin sve-media
pnpm dev
```

桌面窗口里的导入、保存和打开走 Tauri 对话框。上面的浏览器开发模式只用本机文件选择，方便验证同一套时间线。

The desktop window uses Tauri file dialogs. The browser dev server uses a local file picker so the same timeline can be exercised without the window.

## 工程文件 / Project file

`clips` 数组的顺序就是时间线顺序。入点和出点是源素材上的毫秒。

The order of `clips` is the timeline order. In and out points are milliseconds on the source asset.

```json
{
  "version": 1,
  "name": "未命名",
  "assets": [
    {
      "id": "asset-1",
      "name": "interview.mp4",
      "path": "/absolute/path/interview.mp4",
      "durationMs": 12000,
      "width": 1920,
      "height": 1080,
      "frameRate": 30
    }
  ],
  "clips": [
    { "id": "clip-1", "assetId": "asset-1", "inMs": 1000, "outMs": 4000 }
  ]
}
```

## 测试 / Tests

```bash
pnpm test
pnpm test:rust
pnpm e2e
```

`pnpm e2e` 会生成一段测试视频，编译解码器，在 Chrome 里走完导入、修剪、剪切、排序、WebGL 预览和 JSON 工程往返。

`pnpm e2e` generates a test video, builds the decoder, and drives import, trim, split, reorder, WebGL preview, and the JSON project round trip in Chrome.
