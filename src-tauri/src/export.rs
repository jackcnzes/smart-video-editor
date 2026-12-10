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
    #[serde(default)]
    music_assets: Vec<MusicAssetFile>,
    #[serde(default)]
    music: Vec<MusicClipFile>,
    #[serde(default)]
    overlay_assets: Vec<OverlayAssetFile>,
    #[serde(default)]
    overlays: Vec<OverlayClipFile>,
    #[serde(default)]
    subtitles: Vec<SubtitleFile>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct MusicAssetFile {
    id: String,
    path: String,
    duration_ms: u64,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct MusicClipFile {
    asset_id: String,
    in_ms: u64,
    out_ms: u64,
    timeline_in_ms: u64,
    gain: f64,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct OverlayAssetFile {
    id: String,
    path: String,
    kind: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SubtitleFile {
    text: String,
    timeline_in_ms: u64,
    duration_ms: u64,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct OverlayClipFile {
    asset_id: String,
    timeline_in_ms: u64,
    duration_ms: u64,
    x: f64,
    y: f64,
    w: f64,
    h: f64,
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
    #[serde(default)]
    transition: Option<String>,
    #[serde(default)]
    transition_ms: Option<u64>,
    #[serde(default)]
    grade: Option<GradeFile>,
    #[serde(default)]
    keyframes: Vec<KeyframeFile>,
}

#[derive(Debug, Clone, Copy, Deserialize)]
struct GradeFile {
    brightness: f64,
    contrast: f64,
    saturation: f64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct KeyframeFile {
    time_ms: u64,
    #[serde(default)]
    zoom: Option<ZoomFile>,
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
    transition: String,
    transition_ms: u64,
    grade: Option<GradeFile>,
    keyframes: Vec<KeyframeFile>,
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
    let overlays = prepare_overlays(&project, total_ms, out_w, out_h)?;
    let music = prepare_music(&project, total_ms)?;
    let mut plan = if overlays.is_empty() && music.is_empty() {
        ExportPlan {
            graph: filter_graph(&ready, out_w, out_h)?,
            video_label: "[outv]".into(),
            audio: false,
            overlays,
            music,
            captions: Vec::new(),
            caption_seconds: 0.0,
        }
    } else {
        rich_plan(&ready, overlays, music, out_w, out_h)?
    };
    let _captions = attach_captions(
        &mut plan,
        &project.subtitles,
        &ready,
        out_w,
        out_h,
        total_ms,
    )?;
    let limit = Duration::from_secs((60 + total_ms / 50).clamp(60, 7200));
    let ffmpeg = media::resolve_tool("ffmpeg")?;
    let captured = media::run_tool_timeout(
        &ffmpeg,
        &plan_args(&ready, &plan, &output_path, "libx264")?,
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
            &plan_args(&ready, &plan, &output_path, "mpeg4")?,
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
            transition: match clip.transition.as_deref() {
                None | Some("cut") => "cut".into(),
                Some("fade") => "fade".into(),
                Some("dissolve") => "dissolve".into(),
                _ => return Err("不支持的转场".into()),
            },
            transition_ms: clip.transition_ms.unwrap_or(400).clamp(100, 2000),
            grade: clip
                .grade
                .map(normalize_grade)
                .filter(|grade| !grade_is_identity(*grade)),
            keyframes: {
                let mut frames = clip.keyframes.clone();
                for frame in &mut frames {
                    if let Some(zoom) = frame.zoom {
                        frame.zoom = Some(validate_zoom(zoom)?);
                    }
                }
                frames.sort_by_key(|frame| frame.time_ms);
                frames
            },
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
        parts.extend(clip_filters(index, clip, out_w, out_h));
    }
    let labels: String = (0..clips.len())
        .map(|index| format!("[v{index}]"))
        .collect();
    parts.push(format!("{labels}concat=n={}:v=1:a=0[outv]", clips.len()));
    Ok(parts.join(";"))
}

fn clip_filters(index: usize, clip: &ReadyClip, out_w: u32, out_h: u32) -> Vec<String> {
    let extra = extra_filters(clip);
    if clip.keyframes.is_empty() {
        let (x, y, w, h) = zoom_crop(clip.zoom, clip.info.width, clip.info.height);
        let start = clip.in_ms as f64 / 1000.0;
        let end = clip.out_ms as f64 / 1000.0;
        let suffix = if extra.is_empty() {
            String::new()
        } else {
            format!(",{extra}")
        };
        return vec![format!(
            "[{index}:v]trim=start={start:.3}:end={end:.3},setpts=PTS-STARTPTS,crop={w}:{h}:{x}:{y},scale={out_w}:{out_h}:flags=bilinear,setsar=1,{}{suffix}[v{index}]",
            effect_chain(clip.effect)
        )];
    }
    let duration = clip.out_ms - clip.in_ms;
    let count = (duration / 250).clamp(2, 8);
    let step = duration / count;
    let mut parts = Vec::new();
    let mut labels = String::new();
    for seg in 0..count {
        let local_start = seg * step;
        let local_end = if seg + 1 == count {
            duration
        } else {
            (seg + 1) * step
        };
        let mid = local_start + (local_end - local_start) / 2;
        let (x, y, w, h) = zoom_crop(
            zoom_at(clip.zoom, &clip.keyframes, mid),
            clip.info.width,
            clip.info.height,
        );
        let start = (clip.in_ms + local_start) as f64 / 1000.0;
        let end = (clip.in_ms + local_end) as f64 / 1000.0;
        parts.push(format!(
            "[{index}:v]trim=start={start:.3}:end={end:.3},setpts=PTS-STARTPTS,crop={w}:{h}:{x}:{y},scale={out_w}:{out_h}:flags=bilinear,setsar=1,{}[k{index}s{seg}]",
            effect_chain(clip.effect)
        ));
        labels.push_str(&format!("[k{index}s{seg}]"));
    }
    let joined = if extra.is_empty() {
        format!("v{index}")
    } else {
        format!("k{index}")
    };
    parts.push(format!("{labels}concat=n={count}:v=1:a=0[{joined}]"));
    if !extra.is_empty() {
        parts.push(format!("[{joined}]{extra}[v{index}]"));
    }
    parts
}

fn extra_filters(clip: &ReadyClip) -> String {
    let mut parts = Vec::new();
    if let Some(grade) = clip.grade {
        if !grade_is_identity(grade) {
            parts.push(format!(
                "eq=brightness={:.3}:contrast={:.3}:saturation={:.3}",
                grade.brightness, grade.contrast, grade.saturation
            ));
        }
    }
    if let Some(fade) = fade_filter(clip) {
        parts.push(fade);
    }
    parts.join(",")
}

fn fade_filter(clip: &ReadyClip) -> Option<String> {
    if clip.transition == "cut" {
        return None;
    }
    let duration_ms = clip.out_ms - clip.in_ms;
    let window_ms = clip.transition_ms.min(duration_ms).max(1);
    let window = window_ms as f64 / 1000.0;
    if clip.transition == "fade" {
        return Some(format!("fade=t=in:st=0:d={window:.3}"));
    }
    let out_start = ((duration_ms - window_ms) as f64 / 1000.0).max(0.0);
    Some(format!(
        "fade=t=in:st=0:d={window:.3},fade=t=out:st={out_start:.3}:d={window:.3}"
    ))
}

fn zoom_at(base: Option<ZoomFile>, keyframes: &[KeyframeFile], local_ms: u64) -> Option<ZoomFile> {
    if keyframes.is_empty() {
        return base;
    }
    if local_ms <= keyframes[0].time_ms {
        return keyframes[0].zoom;
    }
    let last = keyframes.last()?;
    if local_ms >= last.time_ms {
        return last.zoom;
    }
    let mut index = 1;
    while index < keyframes.len() && keyframes[index].time_ms < local_ms {
        index += 1;
    }
    let left = &keyframes[index - 1];
    let right = &keyframes[index];
    let span = right.time_ms.saturating_sub(left.time_ms).max(1) as f64;
    let t = (local_ms - left.time_ms) as f64 / span;
    let from = left.zoom.unwrap_or(ZoomFile {
        x: 0.0,
        y: 0.0,
        w: 1.0,
        h: 1.0,
    });
    let to = right.zoom.unwrap_or(ZoomFile {
        x: 0.0,
        y: 0.0,
        w: 1.0,
        h: 1.0,
    });
    let zoom = ZoomFile {
        x: from.x + (to.x - from.x) * t,
        y: from.y + (to.y - from.y) * t,
        w: from.w + (to.w - from.w) * t,
        h: from.h + (to.h - from.h) * t,
    };
    if zoom.x.abs() < 0.0001
        && zoom.y.abs() < 0.0001
        && (zoom.w - 1.0).abs() < 0.0001
        && (zoom.h - 1.0).abs() < 0.0001
    {
        None
    } else {
        Some(zoom)
    }
}

fn normalize_grade(grade: GradeFile) -> GradeFile {
    GradeFile {
        brightness: grade.brightness.clamp(-1.0, 1.0),
        contrast: grade.contrast.clamp(0.0, 2.0),
        saturation: grade.saturation.clamp(0.0, 2.0),
    }
}

fn grade_is_identity(grade: GradeFile) -> bool {
    grade.brightness.abs() < 0.0001
        && (grade.contrast - 1.0).abs() < 0.0001
        && (grade.saturation - 1.0).abs() < 0.0001
}

fn attach_captions(
    plan: &mut ExportPlan,
    subtitles: &[SubtitleFile],
    clips: &[ReadyClip],
    width: u32,
    height: u32,
    total_ms: u64,
) -> Result<CaptionCleanup, String> {
    let active: Vec<&SubtitleFile> = subtitles
        .iter()
        .filter(|item| {
            item.timeline_in_ms < total_ms
                && item.duration_ms >= 200
                && !item.text.trim().is_empty()
        })
        .collect();
    if active.is_empty() {
        return Ok(CaptionCleanup { files: Vec::new() });
    }
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_err(|err| err.to_string())?
        .as_nanos();
    let dir = std::env::temp_dir().join(format!("smart-video-editor-captions-{nanos}"));
    let base = clips.len() + plan.overlays.len() + plan.music.len();
    let mut current = plan
        .video_label
        .trim_matches(|ch: char| ch == '[' || ch == ']')
        .to_string();
    let mut files = Vec::new();
    let mut extra = Vec::new();
    for (index, item) in active.iter().enumerate() {
        let path = crate::caption::write_caption(
            &dir,
            &format!("{index}.png"),
            item.text.trim(),
            width,
            height,
        )?;
        let input = base + index;
        let next = format!("cap{index}");
        let start = item.timeline_in_ms as f64 / 1000.0;
        let end = (item.timeline_in_ms + item.duration_ms).min(total_ms) as f64 / 1000.0;
        extra.push(format!("[{input}:v]format=rgba[{next}src]"));
        extra.push(format!(
            "[{current}][{next}src]overlay=0:0:enable='between(t\\,{start:.3}\\,{end:.3})':format=auto[{next}]"
        ));
        current = next;
        files.push(path);
    }
    plan.graph = format!("{};{}", plan.graph, extra.join(";"));
    plan.video_label = format!("[{current}]");
    plan.captions = files.clone();
    plan.caption_seconds = total_ms as f64 / 1000.0;
    Ok(CaptionCleanup { files })
}

struct CaptionCleanup {
    files: Vec<PathBuf>,
}

impl Drop for CaptionCleanup {
    fn drop(&mut self) {
        let mut dir = None;
        for path in &self.files {
            dir = path.parent().map(|parent| parent.to_path_buf());
            let _ = fs::remove_file(path);
        }
        if let Some(dir) = dir {
            let _ = fs::remove_dir(dir);
        }
    }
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

struct ExportPlan {
    graph: String,
    video_label: String,
    audio: bool,
    overlays: Vec<ReadyOverlay>,
    music: Vec<ReadyMusic>,
    captions: Vec<PathBuf>,
    caption_seconds: f64,
}

struct ReadyOverlay {
    path: PathBuf,
    gif: bool,
    x: u32,
    y: u32,
    w: u32,
    h: u32,
    start: f64,
    end: f64,
}

struct ReadyMusic {
    path: PathBuf,
    in_s: f64,
    out_s: f64,
    delay_ms: u64,
    gain: f64,
}

fn prepare_overlays(
    project: &ProjectFile,
    total_ms: u64,
    out_w: u32,
    out_h: u32,
) -> Result<Vec<ReadyOverlay>, String> {
    let mut ready = Vec::new();
    for clip in &project.overlays {
        if clip.timeline_in_ms >= total_ms || clip.duration_ms < 100 {
            continue;
        }
        let asset = project
            .overlay_assets
            .iter()
            .find(|item| item.id == clip.asset_id)
            .ok_or("贴图片段引用了不存在的素材")?;
        let info = media::probe_still_path(&asset.path)?;
        if clip.w < 0.05 || clip.h < 0.05 || clip.x < 0.0 || clip.y < 0.0 {
            return Err("贴图位置无效".into());
        }
        let mut w = media::even_dim((clip.w * f64::from(out_w)).round().max(2.0) as u32);
        let mut h = media::even_dim((clip.h * f64::from(out_h)).round().max(2.0) as u32);
        let x = (clip.x * f64::from(out_w)).round().max(0.0) as u32;
        let y = (clip.y * f64::from(out_h)).round().max(0.0) as u32;
        if x + w > out_w {
            w = media::even_dim(out_w.saturating_sub(x).max(2));
        }
        if y + h > out_h {
            h = media::even_dim(out_h.saturating_sub(y).max(2));
        }
        let end_ms = (clip.timeline_in_ms + clip.duration_ms).min(total_ms);
        ready.push(ReadyOverlay {
            path: PathBuf::from(info.path),
            gif: asset.kind == "gif" || info.kind == "gif",
            x,
            y,
            w,
            h,
            start: clip.timeline_in_ms as f64 / 1000.0,
            end: end_ms as f64 / 1000.0,
        });
    }
    Ok(ready)
}

fn prepare_music(project: &ProjectFile, total_ms: u64) -> Result<Vec<ReadyMusic>, String> {
    let mut ready = Vec::new();
    for clip in &project.music {
        if clip.timeline_in_ms >= total_ms {
            continue;
        }
        let asset = project
            .music_assets
            .iter()
            .find(|item| item.id == clip.asset_id)
            .ok_or("音乐片段引用了不存在的素材")?;
        let info = media::probe_audio_path(&asset.path)?;
        let _ = asset.duration_ms;
        if clip.out_ms <= clip.in_ms
            || clip.out_ms - clip.in_ms < 100
            || clip.out_ms > info.duration_ms.saturating_add(80)
        {
            return Err("音乐片段无效".into());
        }
        if !(0.0..=1.0).contains(&clip.gain) {
            return Err("音量无效".into());
        }
        ready.push(ReadyMusic {
            path: PathBuf::from(info.path),
            in_s: clip.in_ms as f64 / 1000.0,
            out_s: clip.out_ms.min(info.duration_ms) as f64 / 1000.0,
            delay_ms: clip.timeline_in_ms,
            gain: clip.gain,
        });
    }
    Ok(ready)
}

fn rich_plan(
    clips: &[ReadyClip],
    overlays: Vec<ReadyOverlay>,
    music: Vec<ReadyMusic>,
    out_w: u32,
    out_h: u32,
) -> Result<ExportPlan, String> {
    let mut parts = Vec::new();
    parts.push(filter_graph(clips, out_w, out_h)?);
    let mut current = "outv".to_string();
    for (index, overlay) in overlays.iter().enumerate() {
        let input = clips.len() + index;
        let next = format!("lay{index}");
        parts.push(format!(
            "[{input}:v]scale={}:{}:flags=bilinear,format=rgba[st{index}]",
            overlay.w, overlay.h
        ));
        parts.push(format!(
            "[{current}][st{index}]overlay={}:{}:enable='between(t\\,{:.3}\\,{:.3})':format=auto[{next}]",
            overlay.x, overlay.y, overlay.start, overlay.end
        ));
        current = next;
    }
    let mut audio = false;
    if !music.is_empty() {
        let base = clips.len() + overlays.len();
        let mut labels = Vec::new();
        for (index, item) in music.iter().enumerate() {
            let input = base + index;
            parts.push(format!(
                "[{input}:a]atrim=start={:.3}:end={:.3},asetpts=PTS-STARTPTS,volume={:.3},adelay={}:all=1[a{index}]",
                item.in_s, item.out_s, item.gain, item.delay_ms
            ));
            labels.push(format!("[a{index}]"));
        }
        if labels.len() == 1 {
            parts.push(format!("{}anull[outa]", labels[0]));
        } else {
            parts.push(format!(
                "{}amix=inputs={}:duration=longest:normalize=0[outa]",
                labels.concat(),
                labels.len()
            ));
        }
        audio = true;
    }
    let graph = parts.join(";");
    Ok(ExportPlan {
        graph,
        video_label: format!("[{current}]"),
        audio,
        overlays,
        music,
        captions: Vec::new(),
        caption_seconds: 0.0,
    })
}

fn plan_args(
    clips: &[ReadyClip],
    plan: &ExportPlan,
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
    for overlay in &plan.overlays {
        if overlay.gif {
            args.push("-ignore_loop".into());
            args.push("0".into());
        }
        args.push("-i".into());
        args.push(media::path_arg(&overlay.path)?);
    }
    for item in &plan.music {
        args.push("-i".into());
        args.push(media::path_arg(&item.path)?);
    }
    for caption in &plan.captions {
        args.extend([
            "-loop".into(),
            "1".into(),
            "-framerate".into(),
            "25".into(),
            "-t".into(),
            format!("{:.3}", plan.caption_seconds.max(0.1)),
            "-i".into(),
            media::path_arg(caption)?,
        ]);
    }
    args.extend([
        "-filter_complex".into(),
        plan.graph.clone(),
        "-map".into(),
        plan.video_label.clone(),
    ]);
    if plan.audio {
        args.extend([
            "-map".into(),
            "[outa]".into(),
            "-c:a".into(),
            "aac".into(),
            "-b:a".into(),
            "160k".into(),
            "-shortest".into(),
        ]);
    } else {
        args.push("-an".into());
    }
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
    use std::time::Duration;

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

    #[test]
    fn exports_music_and_a_sticker_onto_the_picture() {
        let dir = scratch_dir();
        let video = dir.join("blue.mp4");
        let sticker = dir.join("red.png");
        let gif = dir.join("green.gif");
        let tone = dir.join("tone.wav");
        let ffmpeg = media::resolve_tool("ffmpeg").unwrap();
        assert!(render(
            &ffmpeg,
            &[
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
                video.to_str().unwrap()
            ]
        ));
        assert!(render(
            &ffmpeg,
            &[
                "-f",
                "lavfi",
                "-i",
                "color=c=red:s=160x90",
                "-frames:v",
                "1",
                sticker.to_str().unwrap()
            ]
        ));
        assert!(render(
            &ffmpeg,
            &[
                "-f",
                "lavfi",
                "-i",
                "color=c=green:s=40x40:r=5:d=1",
                gif.to_str().unwrap()
            ]
        ));
        assert!(render(
            &ffmpeg,
            &[
                "-f",
                "lavfi",
                "-i",
                "sine=frequency=440:sample_rate=48000:duration=2",
                tone.to_str().unwrap()
            ]
        ));
        let info = media::probe_path(video.to_str().unwrap()).unwrap();
        let audio = media::probe_audio_path(tone.to_str().unwrap()).unwrap();
        let output = dir.join("with-music.mp4");
        let json = format!(
            r#"{{"version":1,"name":"mix","assets":[{{"id":"v","name":"blue.mp4","path":"{}","durationMs":{},"width":320,"height":180,"frameRate":10}}],"clips":[{{"id":"c","assetId":"v","inMs":0,"outMs":{},"zoom":null,"effect":"none"}}],"musicAssets":[{{"id":"s","name":"tone.wav","path":"{}","durationMs":{},"originUrl":null}}],"music":[{{"id":"m","assetId":"s","inMs":0,"outMs":{},"timelineInMs":0,"gain":1}}],"overlayAssets":[{{"id":"p","name":"red.png","path":"{}","kind":"image","width":160,"height":90,"durationMs":0}},{{"id":"g","name":"green.gif","path":"{}","kind":"gif","width":40,"height":40,"durationMs":1000}}],"overlays":[{{"id":"o","assetId":"p","timelineInMs":0,"durationMs":2000,"x":0.25,"y":0.25,"w":0.5,"h":0.5}},{{"id":"og","assetId":"g","timelineInMs":0,"durationMs":1000,"x":0,"y":0,"w":0.125,"h":0.2222}}]}}"#,
            escape_path(&video),
            info.duration_ms,
            info.duration_ms,
            escape_path(&tone),
            audio.duration_ms,
            audio.duration_ms,
            escape_path(&sticker),
            escape_path(&gif)
        );
        let report = export_project_json(&json, output.to_str().unwrap())
            .unwrap_or_else(|err| panic!("{err}"));
        let frame = media::decode_rgba_path(&report.output, 200, 640).unwrap();
        let center = average_rgb(&frame);
        assert!(center.0 > center.2 + 40, "sticker was not red: {center:?}");
        let corner = average_box(&frame, 8, 8, 28, 28);
        assert!(
            corner.1 > corner.0 + 15 && corner.1 > corner.2 + 15,
            "gif was not green: {corner:?}"
        );
        assert!(audio_energy(&report.output) > 0.02, "export was silent");
        let _ = fs::remove_dir_all(dir);
    }

    fn render(ffmpeg: &Path, tail: &[&str]) -> bool {
        let mut args = vec!["-y", "-hide_banner", "-loglevel", "error"];
        args.extend_from_slice(tail);
        Command::new(ffmpeg)
            .args(args)
            .status()
            .map(|status| status.success())
            .unwrap_or(false)
    }

    fn escape_path(path: &Path) -> String {
        path.display()
            .to_string()
            .replace('\\', "\\\\")
            .replace('"', "\\\"")
    }

    fn average_box(
        frame: &media::RgbaFrame,
        x0: u32,
        y0: u32,
        x1: u32,
        y1: u32,
    ) -> (u32, u32, u32) {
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

    fn audio_energy(path: &str) -> f64 {
        let args = [
            "-v", "error", "-i", path, "-vn", "-ac", "1", "-ar", "8000", "-t", "0.4", "-f",
            "f32le", "pipe:1",
        ]
        .into_iter()
        .map(str::to_string)
        .collect::<Vec<_>>();
        let captured = media::run_tool_timeout(
            &media::resolve_tool("ffmpeg").unwrap(),
            &args,
            Duration::from_secs(30),
        )
        .unwrap();
        let mut sum = 0.0;
        let mut count = 0.0;
        for chunk in captured.stdout.chunks_exact(4) {
            let sample = f32::from_le_bytes(chunk.try_into().unwrap()) as f64;
            sum += sample * sample;
            count += 1.0;
        }
        if count == 0.0 {
            0.0
        } else {
            (sum / count).sqrt()
        }
    }

    #[test]
    fn exports_grade_fade_keyframes_and_a_caption() {
        let dir = scratch_dir();
        let blue = dir.join("blue.mp4");
        let colors = dir.join("colors.mp4");
        let ffmpeg = media::resolve_tool("ffmpeg").unwrap();
        assert!(render(
            &ffmpeg,
            &[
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
                blue.to_str().unwrap()
            ]
        ));
        assert!(render(
            &ffmpeg,
            &[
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
                "-q:v",
                "2",
                colors.to_str().unwrap(),
            ]
        ));
        let info = media::probe_path(blue.to_str().unwrap()).unwrap();
        let dim = export_clip(
            &dir,
            &blue,
            &info,
            "dim.mp4",
            r#","grade":{"brightness":-0.4,"contrast":1,"saturation":1}"#,
        );
        let plain = export_clip(&dir, &blue, &info, "plain.mp4", "");
        let dim_px = average_rgb(&media::decode_rgba_path(&dim, 1000, 640).unwrap());
        let plain_px = average_rgb(&media::decode_rgba_path(&plain, 1000, 640).unwrap());
        assert!(
            dim_px.2 + 30 < plain_px.2,
            "grade {dim_px:?} was not darker than {plain_px:?}"
        );

        let faded = export_clip(
            &dir,
            &blue,
            &info,
            "fade.mp4",
            r#","transition":"fade","transitionMs":500"#,
        );
        let early = average_rgb(&media::decode_rgba_path(&faded, 40, 640).unwrap());
        let late = average_rgb(&media::decode_rgba_path(&faded, 1000, 640).unwrap());
        assert!(
            luma(&early) + 15.0 < luma(&late),
            "fade start {early:?} was not darker than {late:?}"
        );

        let color_info = media::probe_path(colors.to_str().unwrap()).unwrap();
        let moved = export_clip(
            &dir,
            &colors,
            &color_info,
            "move.mp4",
            r#","keyframes":[{"timeMs":0,"zoom":null},{"timeMs":2000,"zoom":{"x":0.5,"y":0.25,"w":0.5,"h":0.5}}]"#,
        );
        let start_px = average_rgb(&media::decode_rgba_path(&moved, 100, 640).unwrap());
        let end_px = average_rgb(&media::decode_rgba_path(&moved, 1700, 640).unwrap());
        assert!(
            end_px.2 > end_px.0 + 30,
            "keyframe end was not blue: {end_px:?}"
        );
        assert!(
            end_px.2 > start_px.2 + 20,
            "keyframe did not move toward blue: start {start_px:?} end {end_px:?}"
        );

        let caption = dir.join("caption.mp4");
        let json = format!(
            r#"{{"version":1,"name":"cap","assets":[{{"id":"a","name":"blue.mp4","path":"{}","durationMs":{},"width":320,"height":180,"frameRate":10}}],"clips":[{{"id":"c","assetId":"a","inMs":0,"outMs":{},"zoom":null,"effect":"none"}}],"subtitles":[{{"id":"s","text":"HI","timelineInMs":0,"durationMs":2000}}]}}"#,
            escape_path(&blue),
            info.duration_ms,
            info.duration_ms
        );
        let report = export_project_json(&json, caption.to_str().unwrap())
            .unwrap_or_else(|err| panic!("{err}"));
        let frame = media::decode_rgba_path(&report.output, 400, 640).unwrap();
        assert!(bright_bottom(&frame) > 180, "caption was not drawn");
        let _ = fs::remove_dir_all(dir);
    }

    fn export_clip(dir: &Path, video: &Path, info: &MediaInfo, name: &str, extra: &str) -> String {
        let output = dir.join(name);
        let json = format!(
            r#"{{"version":1,"name":"clip","assets":[{{"id":"a","name":"blue.mp4","path":"{}","durationMs":{},"width":{},"height":{},"frameRate":10}}],"clips":[{{"id":"c","assetId":"a","inMs":0,"outMs":{},"zoom":null,"effect":"none"{extra}}}]}}"#,
            escape_path(video),
            info.duration_ms,
            info.width,
            info.height,
            info.duration_ms
        );
        export_project_json(&json, output.to_str().unwrap())
            .unwrap_or_else(|err| panic!("{name}: {err}"))
            .output
    }

    fn bright_bottom(frame: &media::RgbaFrame) -> u32 {
        let y0 = frame.height.saturating_sub(50);
        let mut max = 0;
        for y in y0..frame.height {
            for x in frame.width / 4..frame.width * 3 / 4 {
                let i = ((y * frame.width + x) * 4) as usize;
                max = max.max(u32::from(frame.rgba[i]));
            }
        }
        max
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
