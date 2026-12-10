use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, ExitStatus, Stdio};
use std::thread;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};

const VIDEO_EXTENSIONS: &[&str] = &["mp4", "mov", "mkv", "webm", "m4v", "avi"];
const AUDIO_EXTENSIONS: &[&str] = &["mp3", "m4a", "wav", "aac", "flac", "ogg"];
const STILL_EXTENSIONS: &[&str] = &["png", "jpg", "jpeg", "webp", "gif"];

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct MediaInfo {
    pub duration_ms: u64,
    pub width: u32,
    pub height: u32,
    pub frame_rate: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BackendStatus {
    pub ok: bool,
    pub ffmpeg_path: Option<String>,
    pub ffprobe_path: Option<String>,
    pub ffmpeg_version: Option<String>,
    pub message: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RgbaFrame {
    pub width: u32,
    pub height: u32,
    pub rgba: Vec<u8>,
}

pub(crate) struct Captured {
    pub(crate) status: ExitStatus,
    pub(crate) stdout: Vec<u8>,
    pub(crate) stderr: Vec<u8>,
}

pub fn backend_status() -> BackendStatus {
    match (resolve_tool("ffmpeg"), resolve_tool("ffprobe")) {
        (Ok(ffmpeg), Ok(ffprobe)) => {
            let version = run_tool(&ffmpeg, &["-version".to_string()])
                .ok()
                .and_then(|captured| String::from_utf8(captured.stdout).ok())
                .and_then(|text| text.lines().next().map(|line| line.trim().to_string()))
                .filter(|line| !line.is_empty());
            let message = match &version {
                Some(line) => format!("FFmpeg 已就绪 · {line}"),
                None => "FFmpeg 已就绪".to_string(),
            };
            BackendStatus {
                ok: true,
                ffmpeg_path: Some(ffmpeg.display().to_string()),
                ffprobe_path: Some(ffprobe.display().to_string()),
                ffmpeg_version: version,
                message,
            }
        }
        (ffmpeg, ffprobe) => BackendStatus {
            ok: false,
            ffmpeg_path: ffmpeg.ok().map(|path| path.display().to_string()),
            ffprobe_path: ffprobe.ok().map(|path| path.display().to_string()),
            ffmpeg_version: None,
            message: "未找到 FFmpeg 或 ffprobe。请先安装 FFmpeg，并确保它在 PATH 或 /opt/homebrew/bin 中。"
                .into(),
        },
    }
}

pub fn probe_path(raw: &str) -> Result<MediaInfo, String> {
    let path = validate_video(raw)?;
    probe(&path)
}

pub fn decode_rgba_path(raw: &str, time_ms: u64, max_edge: u32) -> Result<RgbaFrame, String> {
    let path = validate_video(raw)?;
    let info = probe(&path)?;
    let max_edge = max_edge.clamp(16, 1280);
    let (width, height) = fit_edge(info.width, info.height, max_edge);
    let seconds = format_seconds(time_ms);
    let filter = format!("scale={width}:{height}:flags=bilinear,setsar=1");
    let captured = run_tool(
        &resolve_tool("ffmpeg")?,
        &[
            "-nostdin".into(),
            "-hide_banner".into(),
            "-loglevel".into(),
            "error".into(),
            "-ss".into(),
            seconds,
            "-i".into(),
            path_arg(&path)?,
            "-map".into(),
            "0:v:0".into(),
            "-an".into(),
            "-frames:v".into(),
            "1".into(),
            "-vf".into(),
            filter,
            "-f".into(),
            "rawvideo".into(),
            "-pix_fmt".into(),
            "rgba".into(),
            "pipe:1".into(),
        ],
    )?;
    if !captured.status.success() {
        return Err(stderr_text(&captured.stderr));
    }
    let expected = width as usize * height as usize * 4;
    if captured.stdout.len() != expected {
        return Err(format!(
            "解码字节数是 {}，期望 {expected}（{width}x{height}）。{}",
            captured.stdout.len(),
            stderr_text(&captured.stderr)
        ));
    }
    Ok(RgbaFrame {
        width,
        height,
        rgba: captured.stdout,
    })
}

pub fn decode_jpeg_path(raw: &str, time_ms: u64, height: u32) -> Result<Vec<u8>, String> {
    let path = validate_video(raw)?;
    let height = height.clamp(16, 240);
    let captured = run_tool(
        &resolve_tool("ffmpeg")?,
        &[
            "-nostdin".into(),
            "-hide_banner".into(),
            "-loglevel".into(),
            "error".into(),
            "-ss".into(),
            format_seconds(time_ms),
            "-i".into(),
            path_arg(&path)?,
            "-map".into(),
            "0:v:0".into(),
            "-an".into(),
            "-frames:v".into(),
            "1".into(),
            "-vf".into(),
            format!("scale=-2:{height}:flags=bilinear"),
            "-f".into(),
            "image2".into(),
            "-c:v".into(),
            "mjpeg".into(),
            "-q:v".into(),
            "5".into(),
            "pipe:1".into(),
        ],
    )?;
    if !captured.status.success() {
        return Err(stderr_text(&captured.stderr));
    }
    if captured.stdout.len() < 4 || captured.stdout[0] != 0xFF || captured.stdout[1] != 0xD8 {
        return Err("FFmpeg 没有返回 JPEG 缩略图".into());
    }
    Ok(captured.stdout)
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AudioInfo {
    pub path: String,
    pub duration_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct StillInfo {
    pub path: String,
    pub width: u32,
    pub height: u32,
    pub duration_ms: u64,
    pub kind: String,
}

pub fn probe_audio_path(raw: &str) -> Result<AudioInfo, String> {
    let path = existing_media(raw)?;
    let value = ffprobe_json(&path)?;
    let streams = value["streams"].as_array().ok_or("ffprobe 没有返回流")?;
    if !streams.iter().any(|stream| stream["codec_type"] == "audio") {
        return Err("文件里没有音频流".into());
    }
    let duration_ms = read_duration_ms(&value)?;
    if duration_ms < 100 {
        return Err("音乐太短".into());
    }
    Ok(AudioInfo {
        path: path.display().to_string(),
        duration_ms,
    })
}

pub fn probe_still_path(raw: &str) -> Result<StillInfo, String> {
    let path = existing_media(raw)?;
    let ext = extension_of(&path);
    if !STILL_EXTENSIONS.contains(&ext.as_str()) {
        return Err("不支持的贴图格式".into());
    }
    let value = ffprobe_json(&path)?;
    let streams = value["streams"].as_array().ok_or("ffprobe 没有返回流")?;
    let video = streams
        .iter()
        .find(|stream| stream["codec_type"] == "video")
        .ok_or("贴图里没有画面")?;
    let width = json_u32(&video["width"]).ok_or("贴图没有宽度")?;
    let height = json_u32(&video["height"]).ok_or("贴图没有高度")?;
    if width == 0 || height == 0 {
        return Err("贴图尺寸无效".into());
    }
    let duration_ms = read_duration_ms(&value).unwrap_or(0);
    Ok(StillInfo {
        path: path.display().to_string(),
        width,
        height,
        duration_ms,
        kind: if ext == "gif" { "gif" } else { "image" }.into(),
    })
}

pub fn fetch_audio_url(url: &str) -> Result<AudioInfo, String> {
    validate_https_url(url)?;
    let dir = std::env::temp_dir().join("smart-video-editor-audio");
    std::fs::create_dir_all(&dir).map_err(|err| err.to_string())?;
    let ext = url
        .split('?')
        .next()
        .and_then(|path| Path::new(path).extension())
        .and_then(|value| value.to_str())
        .unwrap_or("mp3")
        .to_ascii_lowercase();
    let ext = if AUDIO_EXTENSIONS.contains(&ext.as_str()) {
        ext
    } else {
        "mp3".into()
    };
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_err(|err| err.to_string())?
        .as_nanos();
    let dest = dir.join(format!("{nanos}.{ext}"));
    let captured = run_tool_timeout(
        &resolve_tool("curl")?,
        &[
            "-L".into(),
            "--fail".into(),
            "--silent".into(),
            "--show-error".into(),
            "--max-time".into(),
            "60".into(),
            "--max-filesize".into(),
            "83886080".into(),
            "-o".into(),
            path_arg(&dest)?,
            url.to_string(),
        ],
        Duration::from_secs(70),
    )?;
    if !captured.status.success() {
        let _ = std::fs::remove_file(&dest);
        return Err(stderr_text(&captured.stderr));
    }
    match probe_audio_path(&dest.display().to_string()) {
        Ok(info) => Ok(info),
        Err(err) => {
            let _ = std::fs::remove_file(&dest);
            Err(err)
        }
    }
}

pub fn encode_frame(frame: &RgbaFrame) -> Vec<u8> {
    let mut bytes = Vec::with_capacity(8 + frame.rgba.len());
    bytes.extend_from_slice(&frame.width.to_le_bytes());
    bytes.extend_from_slice(&frame.height.to_le_bytes());
    bytes.extend_from_slice(&frame.rgba);
    bytes
}

fn probe(path: &Path) -> Result<MediaInfo, String> {
    let captured = run_tool(
        &resolve_tool("ffprobe")?,
        &[
            "-v".into(),
            "error".into(),
            "-print_format".into(),
            "json".into(),
            "-show_streams".into(),
            "-show_format".into(),
            path_arg(path)?,
        ],
    )?;
    if !captured.status.success() {
        return Err(stderr_text(&captured.stderr));
    }
    let value: serde_json::Value = serde_json::from_slice(&captured.stdout)
        .map_err(|err| format!("无法解析 ffprobe 输出: {err}"))?;
    let streams = value["streams"].as_array().ok_or("ffprobe 没有返回流")?;
    let video = streams
        .iter()
        .find(|stream| {
            stream["codec_type"] == "video"
                && stream["disposition"]["attached_pic"].as_i64() != Some(1)
        })
        .or_else(|| {
            streams
                .iter()
                .find(|stream| stream["codec_type"] == "video")
        })
        .ok_or("文件里没有视频流")?;
    let width = json_u32(&video["width"]).ok_or("视频没有宽度")?;
    let height = json_u32(&video["height"]).ok_or("视频没有高度")?;
    if width == 0 || height == 0 {
        return Err("视频尺寸无效".into());
    }
    let duration = video["duration"]
        .as_str()
        .and_then(|text| text.parse::<f64>().ok())
        .or_else(|| {
            value["format"]["duration"]
                .as_str()
                .and_then(|text| text.parse::<f64>().ok())
        })
        .ok_or("视频没有时长")?;
    if !duration.is_finite() || duration <= 0.0 {
        return Err("视频时长无效".into());
    }
    let frame_rate = video["avg_frame_rate"]
        .as_str()
        .map(parse_rate)
        .filter(|rate| rate.is_finite() && *rate > 0.0)
        .or_else(|| video["r_frame_rate"].as_str().map(parse_rate))
        .unwrap_or(0.0);
    Ok(MediaInfo {
        duration_ms: (duration * 1000.0).round() as u64,
        width,
        height,
        frame_rate,
    })
}

pub(crate) fn validate_video(raw: &str) -> Result<PathBuf, String> {
    if raw.is_empty() || raw.contains('\0') || raw.contains('\n') || raw.contains('\r') {
        return Err("视频路径无效".into());
    }
    let path = PathBuf::from(raw);
    if !path.is_file() {
        return Err("找不到视频文件".into());
    }
    let ext = path
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if !VIDEO_EXTENSIONS.contains(&ext.as_str()) {
        return Err("不支持的视频格式".into());
    }
    Ok(path)
}

pub(crate) fn existing_media(raw: &str) -> Result<PathBuf, String> {
    if raw.is_empty() || raw.contains('\0') || raw.contains('\n') || raw.contains('\r') {
        return Err("素材路径无效".into());
    }
    let path = PathBuf::from(raw);
    if !path.is_file() {
        return Err("找不到素材文件".into());
    }
    Ok(path)
}

fn extension_of(path: &Path) -> String {
    path.extension()
        .and_then(|value| value.to_str())
        .unwrap_or("")
        .to_ascii_lowercase()
}

fn ffprobe_json(path: &Path) -> Result<serde_json::Value, String> {
    let captured = run_tool(
        &resolve_tool("ffprobe")?,
        &[
            "-v".into(),
            "error".into(),
            "-print_format".into(),
            "json".into(),
            "-show_streams".into(),
            "-show_format".into(),
            path_arg(path)?,
        ],
    )?;
    if !captured.status.success() {
        return Err(stderr_text(&captured.stderr));
    }
    serde_json::from_slice(&captured.stdout).map_err(|err| format!("无法解析 ffprobe 输出: {err}"))
}

fn read_duration_ms(value: &serde_json::Value) -> Result<u64, String> {
    let streams = value["streams"].as_array();
    let from_stream = streams.and_then(|items| {
        items.iter().find_map(|stream| {
            stream["duration"]
                .as_str()
                .and_then(|text| text.parse::<f64>().ok())
        })
    });
    let duration = from_stream
        .or_else(|| {
            value["format"]["duration"]
                .as_str()
                .and_then(|text| text.parse::<f64>().ok())
        })
        .ok_or("素材没有时长")?;
    if !duration.is_finite() || duration <= 0.0 {
        return Err("素材时长无效".into());
    }
    Ok((duration * 1000.0).round() as u64)
}

fn validate_https_url(url: &str) -> Result<(), String> {
    let trimmed = url.trim();
    if trimmed != url || trimmed.len() < 12 || trimmed.len() > 2000 {
        return Err("音乐链接无效".into());
    }
    if !trimmed.starts_with("https://") {
        return Err("第三方音乐只接受 https 链接".into());
    }
    if trimmed[8..].starts_with('/') || !trimmed[8..].contains('.') {
        return Err("音乐链接无效".into());
    }
    Ok(())
}

pub(crate) fn path_arg(path: &Path) -> Result<String, String> {
    path.to_str()
        .map(str::to_string)
        .ok_or_else(|| "路径不是 UTF-8".into())
}

pub(crate) fn resolve_tool(name: &str) -> Result<PathBuf, String> {
    let env_key = match name {
        "ffmpeg" => Some("FFMPEG_PATH"),
        "ffprobe" => Some("FFPROBE_PATH"),
        _ => None,
    };
    if let Some(key) = env_key {
        if let Some(value) = std::env::var_os(key) {
            let path = PathBuf::from(&value);
            if path.is_file() {
                return Ok(path);
            }
            return Err(format!("{key} 指向的文件不存在"));
        }
    }
    if let Some(path_var) = std::env::var_os("PATH") {
        for dir in std::env::split_paths(&path_var) {
            let candidate = dir.join(name);
            if candidate.is_file() {
                return Ok(candidate);
            }
        }
    }
    for dir in ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin"] {
        let candidate = Path::new(dir).join(name);
        if candidate.is_file() {
            return Ok(candidate);
        }
    }
    Err(format!("未找到 {name}"))
}

fn run_tool(bin: &Path, args: &[String]) -> Result<Captured, String> {
    run_tool_timeout(bin, args, Duration::from_secs(45))
}

pub(crate) fn run_tool_timeout(
    bin: &Path,
    args: &[String],
    limit: Duration,
) -> Result<Captured, String> {
    let mut child = Command::new(bin)
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|err| format!("无法启动 {}: {err}", bin.display()))?;
    let mut stdout_pipe = child.stdout.take().ok_or("无法读取子进程标准输出")?;
    let mut stderr_pipe = child.stderr.take().ok_or("无法读取子进程标准错误")?;
    let out_handle = thread::spawn(move || {
        let mut buf = Vec::new();
        let _ = stdout_pipe.read_to_end(&mut buf);
        buf
    });
    let err_handle = thread::spawn(move || {
        let mut buf = Vec::new();
        let _ = stderr_pipe.read_to_end(&mut buf);
        buf
    });
    let status = wait_timeout(&mut child, limit)?;
    let stdout = out_handle.join().map_err(|_| "读取 FFmpeg 输出失败")?;
    let stderr = err_handle.join().map_err(|_| "读取 FFmpeg 日志失败")?;
    Ok(Captured {
        status,
        stdout,
        stderr,
    })
}

fn wait_timeout(child: &mut Child, limit: Duration) -> Result<ExitStatus, String> {
    let start = Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(status)) => return Ok(status),
            Ok(None) if start.elapsed() > limit => {
                let _ = child.kill();
                let _ = child.wait();
                return Err("FFmpeg 超时".into());
            }
            Ok(None) => thread::sleep(Duration::from_millis(15)),
            Err(err) => return Err(err.to_string()),
        }
    }
}

fn format_seconds(time_ms: u64) -> String {
    format!("{:.3}", time_ms as f64 / 1000.0)
}

fn fit_edge(width: u32, height: u32, max_edge: u32) -> (u32, u32) {
    let width = width.max(1);
    let height = height.max(1);
    let long_side = width.max(height);
    let (scaled_w, scaled_h) = if long_side <= max_edge {
        (width, height)
    } else {
        let scale = f64::from(max_edge) / f64::from(long_side);
        (
            (f64::from(width) * scale).round().max(1.0) as u32,
            (f64::from(height) * scale).round().max(1.0) as u32,
        )
    };
    (even_dim(scaled_w), even_dim(scaled_h))
}

pub(crate) fn even_dim(value: u32) -> u32 {
    (value.max(2) & !1).max(2)
}

fn parse_rate(raw: &str) -> f64 {
    let mut parts = raw.split('/');
    let numerator: f64 = parts.next().unwrap_or("0").parse().unwrap_or(0.0);
    let denominator: f64 = parts.next().unwrap_or("1").parse().unwrap_or(1.0);
    if denominator == 0.0 {
        0.0
    } else {
        numerator / denominator
    }
}

fn json_u32(value: &serde_json::Value) -> Option<u32> {
    value
        .as_u64()
        .map(|number| number as u32)
        .or_else(|| value.as_f64().map(|number| number.round() as u32))
}

pub(crate) fn stderr_text(bytes: &[u8]) -> String {
    let text = String::from_utf8_lossy(bytes);
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return "FFmpeg 失败".into();
    }
    trimmed.chars().take(400).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn fit_edge_preserves_small_frames_and_scales_large_ones() {
        assert_eq!(fit_edge(320, 180, 640), (320, 180));
        assert_eq!(fit_edge(1919, 1080, 640), (640, 360));
        assert_eq!(fit_edge(15, 9, 10), (10, 6));
        let (width, height) = fit_edge(1, 1, 64);
        assert_eq!((width, height), (2, 2));
    }

    #[test]
    fn encode_frame_prefixes_little_endian_size() {
        let frame = RgbaFrame {
            width: 2,
            height: 1,
            rgba: vec![1, 2, 3, 4, 5, 6, 7, 8],
        };
        let bytes = encode_frame(&frame);
        assert_eq!(u32::from_le_bytes(bytes[0..4].try_into().unwrap()), 2);
        assert_eq!(u32::from_le_bytes(bytes[4..8].try_into().unwrap()), 1);
        assert_eq!(&bytes[8..], &frame.rgba[..]);
    }

    #[test]
    fn rejects_music_links_that_are_not_https() {
        let err = fetch_audio_url("http://cdn.example/song.mp3").unwrap_err();
        assert!(err.contains("https"), "{err}");
        let err = fetch_audio_url("https:///song.mp3").unwrap_err();
        assert!(err.contains("无效"), "{err}");
    }

    #[test]
    fn rejects_non_video_files() {
        let dir = scratch_dir();
        let file = dir.join("notes.txt");
        fs::write(&file, b"hello").unwrap();
        let err = probe_path(file.to_str().unwrap()).unwrap_err();
        assert!(err.contains("不支持"));
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn decodes_distinct_frames_from_ffmpeg() {
        let dir = scratch_dir();
        let video = dir.join("sample.mp4");
        let ffmpeg = resolve_tool("ffmpeg").expect("ffmpeg");
        let status = Command::new(ffmpeg)
            .args([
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
                video.to_str().unwrap(),
            ])
            .status()
            .unwrap();
        assert!(status.success());

        let info = probe_path(video.to_str().unwrap()).unwrap();
        assert_eq!(info.width, 320);
        assert_eq!(info.height, 180);
        assert!(
            (3900..=4100).contains(&info.duration_ms),
            "{}",
            info.duration_ms
        );
        assert!((info.frame_rate - 10.0).abs() < 0.1, "{}", info.frame_rate);

        let start = decode_rgba_path(video.to_str().unwrap(), 0, 320).unwrap();
        let later = decode_rgba_path(video.to_str().unwrap(), 2000, 320).unwrap();
        let again = decode_rgba_path(video.to_str().unwrap(), 0, 320).unwrap();
        assert_eq!(start.width, 320);
        assert_eq!(start.height, 180);
        assert_eq!(start.rgba.len(), 320 * 180 * 4);
        assert_eq!(start, again);
        let different = start
            .rgba
            .iter()
            .zip(later.rgba.iter())
            .filter(|(left, right)| left != right)
            .count();
        assert!(
            different > start.rgba.len() / 10,
            "frames at 0ms and 2000ms were too similar ({different})"
        );
        assert!(start.rgba.iter().any(|byte| *byte != 0));

        let thumb = decode_jpeg_path(video.to_str().unwrap(), 0, 48).unwrap();
        assert_eq!(&thumb[0..2], &[0xFF, 0xD8]);

        let encoded = encode_frame(&start);
        assert_eq!(encoded.len(), 8 + start.rgba.len());
        let _ = fs::remove_dir_all(dir);
    }

    fn scratch_dir() -> PathBuf {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("sve-test-{nanos}"));
        fs::create_dir_all(&dir).unwrap();
        dir
    }
}
