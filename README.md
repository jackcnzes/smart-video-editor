# 智能剪辑 / Smart Video Editor

桌面粗剪工具。可以导入视频，在时间线上修剪、剪切和排序，对片段做局部放大和渲染效果，加上自己的音乐、一条 https 音乐链接、贴图和 GIF，用 WebGL 预览画面，再导出成片。

A desktop rough-cut editor. Import a video, trim, split, and reorder clips, zoom into a region, apply a render effect, add your own music, an https music link, stickers, and GIFs, preview the picture in WebGL, and export a movie.

## 现在能做的 / What it does

- 导入本地视频，读取时长和分辨率。Import a local video and read its duration and resolution.
- 修剪入点、出点，或在播放头处把一个片段切成两段。Trim the in and out points, or split a clip at the playhead.
- 拖动片段，或用前移 / 后移调整顺序。Drag clips, or nudge them earlier or later.
- 在预览上拖一个方框，或填写区域百分比，把那一块放大到整个画面。方框会收成和画面相同的宽高比，避免拉变形。Drag a box on the preview, or type the region in percent, to zoom that region to the full frame. The box is fitted to the frame aspect so it does not stretch.
- 渲染效果：无、变暗、黑白、暖色。效果写在片段上，预览和导出用同一套参数。Render effects: none, dim, black and white, and warm. The effect belongs to the clip, and preview and export use the same parameters.
- 预览当前画面。FFmpeg 解码出 RGBA，再上传到 WebGL2 纹理。Preview the current frame. FFmpeg decodes RGBA and the app uploads it to a WebGL2 texture.
- 导入本地音乐（mp3、m4a、wav、aac、flac、ogg），或粘贴一条直接的 https 音频链接。链接会下载到本机，最长 60 秒、最大 80MB。这不是曲库，也不会去抓取音乐平台。Import local music (mp3, m4a, wav, aac, flac, ogg), or paste a direct https audio link. The link is downloaded locally, with a 60 second and 80MB limit. This is not a music catalog, and it does not scrape a music service.
- 导入贴图和 GIF（png、jpg、webp、gif）。它们铺在预览画面上，播放时 GIF 会动。Import stickers and GIFs (png, jpg, webp, gif). They sit on top of the preview, and a GIF animates while you play.
- 导出一条 mp4。按时间线顺序拼接片段，带上每个片段的入出点、放大和效果。有音乐时，音乐会铺到成片里，并在画面结束时截断。贴图和 GIF 会烧进画面。没有音乐时，成片仍然只有画面。原视频自带的声音这一阶段不混入。Export an mp4. Clips are concatenated in timeline order, with each clip's in and out, zoom, and effect. When music is present it is mixed into the movie and cut off when the picture ends. Stickers and GIFs are burned into the picture. With no music, the movie is still picture only. Audio from the source video is not mixed in this phase.
- 工程是一份 JSON 时间线。没有放大、效果、音乐或贴图的旧工程仍然能打开。The project file is a JSON timeline. Older projects without zoom, an effect, music, or stickers still open.

- 按一句话目标做智能粗剪。填写一个 OpenAI 兼容接口、模型名和密钥，模型只返回要保留的片段、入出点、效果和局部放大。程序检查后再替换视频时间线，音乐和贴图留在原处。密钥不写入工程。接口用 https；本机的 http（127.0.0.1 或 localhost）也可以，方便接入本机模型。Ask for a rough cut in one sentence. Fill in an OpenAI-compatible base URL, model name, and key. The model only returns which clips to keep, with in and out points, an effect, and a zoom. The app checks that decision and then replaces the video timeline. Music and stickers stay where they are. The key is not written into the project. The URL is https, or http on this machine (127.0.0.1 or localhost) for a local model.

- 字幕、转场、调色和放大关键帧。转场有硬切、淡入和叠化。调色改亮度、对比度和饱和度。关键帧记录片段里不同时间的放大，预览会平滑过渡，导出按时间分成几段。字幕显示在预览下方，并烧进成片。旧工程没有这些字段也能打开。Subtitles, transitions, color, and zoom keyframes. Transitions are a cut, a fade in, or a dissolve. Color changes brightness, contrast, and saturation. A keyframe stores the zoom at a time in the clip; preview moves smoothly and export splits that move into a few steps. Subtitles sit under the preview and are burned into the movie. Older projects without these fields still open.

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

`pnpm e2e` 会生成测试视频，编译解码器，在 Chrome 里走完导入、修剪、剪切、排序、WebGL 预览、JSON 工程往返、局部放大、黑白效果和导出，再导入音乐和贴图，确认贴图没有写进预览纹理，导出的成片带有贴图和音乐，并用一个本机的兼容接口走完智能粗剪。最后把亮度调暗再调回，确认画面校验和不变，记下关键帧，并在画面上看到字幕。

`pnpm e2e` generates test videos, builds the decoder, and drives import, trim, split, reorder, WebGL preview, the JSON round trip, regional zoom, the black-and-white effect, and export in Chrome. It then imports music and a sticker, checks that the sticker stays off the preview texture, checks that the exported movie contains the sticker and the music, and runs a smart rough cut against a local compatible endpoint. It then darkens the grade and restores it, checks that the frame checksum is unchanged, stores a keyframe, and shows a caption on the picture.
