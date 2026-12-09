use std::fs;
use std::path::{Path, PathBuf};
use std::time::Duration;

use serde::{Deserialize, Serialize};

use crate::media::{self, MediaInfo};

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ExportReport {
    pub output: String,
    pub duration_ms: u64,
    pub width: u32,
    pub height: u32,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ProjectFile {
    version: u32,
    name: String,
    assets: Vec<AssetFile>,
    clips: Vec<ClipFile>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct AssetFile {
    id: String,
    path: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ClipFile {
    asset_id: String,
    in_ms: u64,
    out_ms: u64,
    #[serde(default)]
    zoom: Option<ZoomFile>,
    #[serde(default)]
    effect: Option<String>,
}

#[derive(Debug, Clone, Copy, Deserialize)]
struct ZoomFile {
    x: f64,
    y: f64,
    w: f64,
    h: f64,
}

#[derive(Clone, Copy)]
enum Effect {
    None,
    Dim,
    Mono,
    Warm,
}

struct ReadyClip {
    path: PathBuf,
    info: MediaInfo,
    in_ms: u64,
    out_ms: u64,
    zoom: Option<ZoomFile>,
    effect: Effect,
}

pub fn export_project_file(project_path: &str, output: &str) -> Result<ExportReport, String> {
    let path = json_path(project_path, true)?;
    let meta = fs::metadata(&path).map_err(|err| err.to_string())?;
    if meta.len() > 20_000_000 {
        return Err("工程文件过大".into());
    }
    let json = fs::read_to_string(path).map_err(|err| err.to_string())?;
    export_project_json(&json, output)
}

pub fn export_project_json(project_json: &str, output: &str) -> Result<ExportReport, String> {
    if project_json.len() > 20_000_000 {
        return Err("工程文件过大".into());
    }
    let output_path = validate_output(output)?;
    let project: ProjectFile =
        serde_json::from_str(project_json).map_err(|_| "工程文件不是 JSON".to_string())?;
    if project.version != 1 {
        return Err("不支持的工程版本".into());
    }
    if project.name.trim().is_empty() {
        return Err("工程缺少名称".into());
    }
    if project.clips.is_empty() {
        return Err("时间线上没有片段".into());
    }
    let ready = prepare_clips(&project)?;
    let out_w = media::even_dim(ready[0].info.width);
    let out_h = media::even_dim(ready[0].info.height);
    let total_ms: u64 = ready.iter().map(|clip| clip.out_ms - clip.in_ms).sum();
    let graph = filter_graph(&ready, out_w, out_h)?;
    let limit = Duration::from_secs((60 + total_ms / 50).clamp(60, 7200));
    let ffmpeg = media::resolve_tool("ffmpeg")?;
    let captured = media::run_tool_timeout(
        &ffmpeg,
        &ffmpeg_args(&ready, &graph, &output_path, "libx264")?,
        limit,
    )?;
    if !captured.status.success() {
        let err = media::stderr_text(&captured.stderr);
        let missing_x264 =
            err.to_ascii_lowercase().contains("libx264") || err.contains("Unknown encoder");
        if !missing_x264 {
            return Err(err);
        }
        let retry = media::run_tool_timeout(
            &ffmpeg,
            &ffmpeg_args(&ready, &graph, &output_path, "mpeg4")?,
            limit,
        )?;
        if !retry.status.success() {
            return Err(media::stderr_text(&retry.stderr));
        }
    }
    let info = media::probe_path(&output_path.display().to_string())?;
    Ok(ExportReport {
        output: output_path.display().to_string(),
        duration_ms: info.duration_ms,
        width: info.width,
        height: info.height,
    })
}

fn prepare_clips(project: &ProjectFile) -> Result<Vec<ReadyClip>, String> {
    let mut ready = Vec::with_capacity(project.clips.len());
    for clip in &project.clips {
        let asset = project
            .assets
            .iter()
            .find(|item| item.id == clip.asset_id)
            .ok_or("片段引用了不存在的素材")?;
        let path = media::validate_video(&asset.path)?;
        let info = media::probe_path(path.to_str().ok_or("路径不是 UTF-8")?)?;
        if clip.out_ms <= clip.in_ms || clip.out_ms - clip.in_ms < 100 {
            return Err("片段出入点无效".into());
        }
        if clip.out_ms > info.duration_ms.saturating_add(80) {
            return Err("片段出点超过了视频时长".into());
        }
        let zoom = match clip.zoom {
            Some(zoom) => Some(validate_zoom(zoom)?),
            None => None,
        };
        let out_ms = clip.out_ms.min(info.duration_ms);
        ready.push(ReadyClip {
            path,
            info,
            in_ms: clip.in_ms,
            out_ms,
            zoom,
            effect: parse_effect(clip.effect.as_deref().unwrap_or("none"))?,
        });
    }
    Ok(ready)
}

fn validate_zoom(zoom: ZoomFile) -> Result<ZoomFile, String> {
    for value in [zoom.x, zoom.y, zoom.w, zoom.h] {
        if !value.is_finite() {
            return Err("局部放大无效".into());
        }
    }
    if zoom.x < 0.0
        || zoom.y < 0.0
        || zoom.w < 0.05
        || zoom.h < 0.05
        || zoom.x + zoom.w > 1.01
        || zoom.y + zoom.h > 1.01
    {
        return Err("局部放大超出画面".into());
    }
    Ok(zoom)
}

fn parse_effect(name: &str) -> Result<Effect, String> {
    match name {
        "none" => Ok(Effect::None),
        "dim" => Ok(Effect::Dim),
        "mono" => Ok(Effect::Mono),
        "warm" => Ok(Effect::Warm),
        _ => Err("不支持的渲染效果".into()),
    }
}

fn filter_graph(clips: &[ReadyClip], out_w: u32, out_h: u32) -> Result<String, String> {
    let mut parts = Vec::with_capacity(clips.len() + 1);
    for (index, clip) in clips.iter().enumerate() {
        let (x, y, w, h) = zoom_crop(clip.zoom, clip.info.width, clip.info.height);
        let start = clip.in_ms as f64 / 1000.0;
        let end = clip.out_ms as f64 / 1000.0;
        parts.push(format!(
            "[{index}:v]trim=start={start:.3}:end={end:.3},setpts=PTS-STARTPTS,crop={w}:{h}:{x}:{y},scale={out_w}:{out_h}:flags=bilinear,setsar=1,{}[v{index}]",
            effect_chain(clip.effect)
        ));
    }
    let labels: String = (0..clips.len())
        .map(|index| format!("[v{index}]"))
        .collect();
    parts.push(format!("{labels}concat=n={}:v=1:a=0[outv]", clips.len()));
    Ok(parts.join(";"))
}

fn effect_chain(effect: Effect) -> &'static str {
    match effect {
        Effect::None => "format=yuv420p",
        Effect::Dim => "format=rgb24,lutrgb=r=val*0.55:g=val*0.55:b=val*0.55,format=yuv420p",
        Effect::Mono => {
            "format=rgb24,colorchannelmixer=0.299:0.587:0.114:0:0.299:0.587:0.114:0:0.299:0.587:0.114:0,format=yuv420p"
        }
        Effect::Warm => "format=rgb24,lutrgb=r='min(val*1.12\\,255)':g=val:b='min(val*0.82\\,255)',format=yuv420p",
    }
}

fn zoom_crop(zoom: Option<ZoomFile>, width: u32, height: u32) -> (u32, u32, u32, u32) {
    let width = media::even_dim(width);
    let height = media::even_dim(height);
    let (x, y, w, h) = match zoom {
        Some(zoom) => (
            (zoom.x * f64::from(width)).round() as i32,
            (zoom.y * f64::from(height)).round() as i32,
            (zoom.w * f64::from(width)).round() as i32,
            (zoom.h * f64::from(height)).round() as i32,
        ),
        None => (0, 0, width as i32, height as i32),
    };
    let mut w = (w.max(2)) & !1;
    let mut h = (h.max(2)) & !1;
    let x = (x.max(0)) & !1;
    let y = (y.max(0)) & !1;
    if x + w > width as i32 {
        w = ((width as i32 - x).max(2)) & !1;
    }
    if y + h > height as i32 {
        h = ((height as i32 - y).max(2)) & !1;
    }
    (x as u32, y as u32, w as u32, h as u32)
}

fn ffmpeg_args(
    clips: &[ReadyClip],
    graph: &str,
    output: &Path,
    codec: &str,
) -> Result<Vec<String>, String> {
    let mut args = vec![
        "-y".into(),
        "-nostdin".into(),
        "-hide_banner".into(),
        "-loglevel".into(),
        "error".into(),
    ];
    for clip in clips {
        args.push("-i".into());
        args.push(media::path_arg(&clip.path)?);
    }
    args.extend([
        "-filter_complex".into(),
        graph.to_string(),
        "-map".into(),
        "[outv]".into(),
        "-an".into(),
    ]);
    args.extend(codec_args(codec));
    args.push(media::path_arg(output)?);
    Ok(args)
}

fn codec_args(codec: &str) -> Vec<String> {
    if codec == "libx264" {
        [
            "-c:v", "libx264", "-preset", "veryfast", "-crf", "18", "-pix_fmt", "yuv420p",
        ]
        .into_iter()
        .map(str::to_string)
        .collect()
    } else {
        ["-c:v", "mpeg4", "-q:v", "3", "-pix_fmt", "yuv420p"]
            .into_iter()
            .map(str::to_string)
            .collect()
    }
}

fn validate_output(raw: &str) -> Result<PathBuf, String> {
    if raw.is_empty() || raw.contains('\0') || raw.contains('\n') || raw.contains('\r') {
        return Err("导出路径无效".into());
    }
    let path = PathBuf::from(raw);
    let ext = path
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if ext != "mp4" {
        return Err("导出文件需要使用 .mp4".into());
    }
    if let Some(parent) = path.parent() {
        if !parent.as_os_str().is_empty() && !parent.is_dir() {
            return Err("导出目录不存在".into());
        }
    }
    Ok(path)
}

fn json_path(raw: &str, must_exist: bool) -> Result<PathBuf, String> {
    if raw.is_empty() || raw.contains('\0') {
        return Err("工程路径无效".into());
    }
    let path = PathBuf::from(raw);
    let ext = path
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if ext != "json" {
        return Err("工程文件需要使用 .json".into());
    }
    if must_exist && !path.is_file() {
        return Err("找不到工程文件".into());
    }
    Ok(path)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::process::Command;

    #[test]
    fn crop_of_the_right_half_stays_on_even_pixels() {
        let zoom = Some(ZoomFile {
            x: 0.5,
            y: 0.25,
            w: 0.5,
            h: 0.5,
        });
        assert_eq!(zoom_crop(zoom, 320, 180), (160, 44, 160, 90));
        assert_eq!(zoom_crop(None, 320, 180), (0, 0, 320, 180));
    }

    #[test]
    fn rejects_an_empty_timeline_and_a_non_mp4() {
        let empty = r#"{"version":1,"name":"空","assets":[],"clips":[]}"#;
        let err = export_project_json(empty, "/tmp/empty.mp4").unwrap_err();
        assert!(err.contains("没有片段"), "{err}");
        let err = export_project_json(empty, "/tmp/empty.txt").unwrap_err();
        assert!(err.contains(".mp4"), "{err}");
    }

    #[test]
    fn exports_zoom_and_effects_from_a_split_color_frame() {
        let dir = scratch_dir();
        let video = dir.join("colors.mp4");
        let status = Command::new(media::resolve_tool("ffmpeg").unwrap())
            .args([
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
                video.to_str().unwrap(),
            ])
            .status()
            .unwrap();
        assert!(status.success());
        let info = media::probe_path(video.to_str().unwrap()).unwrap();
        let plain = export_case(&dir, &video, &info, "none", "plain.mp4");
        let mono = export_case(&dir, &video, &info, "mono", "mono.mp4");
        let dim = export_case(&dir, &video, &info, "dim", "dim.mp4");
        let warm = export_case(&dir, &video, &info, "warm", "warm.mp4");
        for report in [&plain, &mono, &dim, &warm] {
            assert!(report.duration_ms > 500, "{}", report.duration_ms);
            assert_eq!(report.width, info.width);
            assert_eq!(report.height, info.height);
        }
        let plain_px = average_rgb(&media::decode_rgba_path(&plain.output, 200, 640).unwrap());
        let mono_px = average_rgb(&media::decode_rgba_path(&mono.output, 200, 640).unwrap());
        let dim_px = average_rgb(&media::decode_rgba_path(&dim.output, 200, 640).unwrap());
        assert!(
            plain_px.2 > plain_px.0 + 40 && plain_px.2 > plain_px.1 + 20,
            "zoomed frame was not blue: {plain_px:?}"
        );
        assert!(
            channel_gap(&mono_px) < 18 && mono_px.0 > 5,
            "mono frame was not gray: {mono_px:?}"
        );
        assert!(
            luma(&dim_px) < luma(&plain_px) * 0.85,
            "dim {:?} was not darker than {:?}",
            dim_px,
            plain_px
        );
        let _ = fs::remove_dir_all(dir);
    }

    fn export_case(
        dir: &Path,
        video: &Path,
        info: &MediaInfo,
        effect: &str,
        name: &str,
    ) -> ExportReport {
        let output = dir.join(name);
        let json = format!(
            r#"{{"version":1,"name":"zoom","assets":[{{"id":"a","name":"colors.mp4","path":"{}","durationMs":{},"width":{},"height":{},"frameRate":10}}],"clips":[{{"id":"c","assetId":"a","inMs":0,"outMs":{},"zoom":{{"x":0.5,"y":0.25,"w":0.5,"h":0.5}},"effect":"{effect}"}}]}}"#,
            video
                .display()
                .to_string()
                .replace('\\', "\\\\")
                .replace('"', "\\\""),
            info.duration_ms,
            info.width,
            info.height,
            info.duration_ms
        );
        export_project_json(&json, output.to_str().unwrap())
            .unwrap_or_else(|err| panic!("{effect}: {err}"))
    }

    fn average_rgb(frame: &media::RgbaFrame) -> (u32, u32, u32) {
        let x0 = frame.width / 4;
        let x1 = frame.width * 3 / 4;
        let y0 = frame.height / 4;
        let y1 = frame.height * 3 / 4;
        let mut r = 0u64;
        let mut g = 0u64;
        let mut b = 0u64;
        let mut n = 0u64;
        for y in y0..y1 {
            for x in x0..x1 {
                let i = ((y * frame.width + x) * 4) as usize;
                r += u64::from(frame.rgba[i]);
                g += u64::from(frame.rgba[i + 1]);
                b += u64::from(frame.rgba[i + 2]);
                n += 1;
            }
        }
        ((r / n) as u32, (g / n) as u32, (b / n) as u32)
    }

    fn channel_gap(pixel: &(u32, u32, u32)) -> u32 {
        pixel
            .0
            .abs_diff(pixel.1)
            .max(pixel.1.abs_diff(pixel.2))
            .max(pixel.0.abs_diff(pixel.2))
    }

    fn luma(pixel: &(u32, u32, u32)) -> f64 {
        f64::from(pixel.0) * 0.299 + f64::from(pixel.1) * 0.587 + f64::from(pixel.2) * 0.114
    }

    fn scratch_dir() -> PathBuf {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("sve-export-{nanos}"));
        fs::create_dir_all(&dir).unwrap();
        dir
    }
}
