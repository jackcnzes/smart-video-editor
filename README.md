# 智能剪辑 / Smart Video Editor

桌面粗剪工具。可以导入视频，在时间线上修剪、剪切和排序，对片段做局部放大和渲染效果，用 WebGL 预览，再导出成片。

A desktop rough-cut editor. Import a video, trim, split, and reorder clips, zoom into a region, apply a render effect, preview it in WebGL, and export a movie.

## 现在能做的 / What it does

- 导入本地视频，读取时长和分辨率。Import a local video and read its duration and resolution.
- 修剪入点、出点，或在播放头处把一个片段切成两段。Trim the in and out points, or split a clip at the playhead.
- 拖动片段，或用前移 / 后移调整顺序。Drag clips, or nudge them earlier or later.
- 在预览上拖一个方框，或填写区域百分比，把那一块放大到整个画面。方框会收成和画面相同的宽高比，避免拉变形。Drag a box on the preview, or type the region in percent, to zoom that region to the full frame. The box is fitted to the frame aspect so it does not stretch.
- 渲染效果：无、变暗、黑白、暖色。效果写在片段上，预览和导出用同一套参数。Render effects: none, dim, black and white, and warm. The effect belongs to the clip, and preview and export use the same parameters.
- 预览当前画面。FFmpeg 解码出 RGBA，再上传到 WebGL2 纹理。Preview the current frame. FFmpeg decodes RGBA and the app uploads it to a WebGL2 texture.
- 导出一条 mp4。按时间线顺序拼接片段，带上每个片段的入出点、放大和效果。这一阶段的成片只有画面。Export an mp4. Clips are concatenated in timeline order, with each clip's in and out, zoom, and effect. This phase exports the picture only.
- 工程是一份 JSON 时间线。没有放大和效果的旧工程仍然能打开。The project file is a JSON timeline. Older projects without zoom or an effect still open.

还没有音乐、表情包、GIF，也没有大模型粗剪。

Music, stickers, GIFs, and model rough-cut are not in yet.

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
    {
      "id": "clip-1",
      "assetId": "asset-1",
      "inMs": 1000,
      "outMs": 4000,
      "zoom": { "x": 0.5, "y": 0.25, "w": 0.5, "h": 0.5 },
      "effect": "none"
    }
  ]
}
```

## 测试 / Tests

```bash
pnpm test
pnpm test:rust
pnpm e2e
```

`zoom` 用 0 到 1 的坐标描述源画面里的一块区域，缺省是整幅画面。`effect` 可以是 `none`、`dim`、`mono` 或 `warm`。

`zoom` is a region of the source frame in 0 to 1 coordinates. When it is absent, the whole frame is used. `effect` is `none`, `dim`, `mono`, or `warm`.

`pnpm e2e` 会生成测试视频，编译解码器，在 Chrome 里走完导入、修剪、剪切、排序、WebGL 预览、JSON 工程往返，以及局部放大、黑白效果和导出。

`pnpm e2e` generates test videos, builds the decoder, and drives import, trim, split, reorder, WebGL preview, the JSON round trip, regional zoom, the black-and-white effect, and export in Chrome.
