use std::fs;
use std::path::PathBuf;

use tauri::ipc::Response;

use crate::export::{self, ExportReport};
use crate::media::{self, AudioInfo, BackendStatus, MediaInfo, StillInfo};
use crate::suggest::{self, SuggestReply};

#[tauri::command]
pub fn media_backend() -> BackendStatus {
    media::backend_status()
}

#[tauri::command]
pub fn probe_media(path: String) -> Result<MediaInfo, String> {
    media::probe_path(&path)
}

#[tauri::command]
pub fn decode_frame(path: String, time_ms: u64, max_edge: u32) -> Result<Response, String> {
    let frame = media::decode_rgba_path(&path, time_ms, max_edge)?;
    Ok(Response::new(media::encode_frame(&frame)))
}

#[tauri::command]
pub fn decode_thumb(path: String, time_ms: u64, height: u32) -> Result<Response, String> {
    let jpeg = media::decode_jpeg_path(&path, time_ms, height)?;
    Ok(Response::new(jpeg))
}

#[tauri::command]
pub fn probe_audio(path: String) -> Result<AudioInfo, String> {
    media::probe_audio_path(&path)
}

#[tauri::command]
pub fn probe_still(path: String) -> Result<StillInfo, String> {
    media::probe_still_path(&path)
}

#[tauri::command]
pub fn fetch_remote_audio(url: String) -> Result<AudioInfo, String> {
    media::fetch_audio_url(&url)
}

#[tauri::command]
pub fn suggest_cut(
    base_url: String,
    model: String,
    api_key: String,
    prompt: String,
) -> Result<SuggestReply, String> {
    let content = suggest::suggest_cut(&base_url, &model, &api_key, &prompt)?;
    Ok(SuggestReply { content })
}

#[tauri::command]
pub fn export_movie(project_json: String, output: String) -> Result<ExportReport, String> {
    export::export_project_json(&project_json, &output)
}

#[tauri::command]
pub fn read_project_file(path: String) -> Result<String, String> {
    let path = json_file(&path, true)?;
    let meta = fs::metadata(&path).map_err(|err| err.to_string())?;
    if meta.len() > 20_000_000 {
        return Err("工程文件过大".into());
    }
    fs::read_to_string(path).map_err(|err| err.to_string())
}

#[tauri::command]
pub fn write_project_file(path: String, contents: String) -> Result<(), String> {
    if contents.len() > 20_000_000 {
        return Err("工程文件过大".into());
    }
    let path = json_file(&path, false)?;
    if let Some(parent) = path.parent() {
        if !parent.as_os_str().is_empty() && !parent.is_dir() {
            return Err("目录不存在".into());
        }
    }
    fs::write(path, contents).map_err(|err| err.to_string())
}

fn json_file(raw: &str, must_exist: bool) -> Result<PathBuf, String> {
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
