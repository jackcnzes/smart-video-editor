use std::env;
use std::io::{self, Read, Write};
use std::process::ExitCode;

use smart_video_editor_lib::export::export_project_file;
use smart_video_editor_lib::media::{
    backend_status, decode_jpeg_path, decode_rgba_path, encode_frame, fetch_audio_url,
    probe_audio_path, probe_path, probe_still_path,
};
use smart_video_editor_lib::suggest::suggest_cut;

fn main() -> ExitCode {
    if let Err(err) = run() {
        eprintln!("{err}");
        ExitCode::from(1)
    } else {
        ExitCode::SUCCESS
    }
}

fn run() -> Result<(), String> {
    let args: Vec<String> = env::args().skip(1).collect();
    match args.first().map(String::as_str) {
        Some("health") => {
            let status = backend_status();
            println!(
                "{}",
                serde_json::to_string(&status).map_err(|err| err.to_string())?
            );
            Ok(())
        }
        Some("probe") => {
            let path = flag(&args, "path")?;
            let info = probe_path(&path)?;
            println!(
                "{}",
                serde_json::to_string(&info).map_err(|err| err.to_string())?
            );
            Ok(())
        }
        Some("frame") => {
            let path = flag(&args, "path")?;
            let time_ms = flag_u64(&args, "time-ms")?;
            let max_edge = flag_u64(&args, "max-edge")? as u32;
            let frame = decode_rgba_path(&path, time_ms, max_edge)?;
            write_stdout(&encode_frame(&frame))
        }
        Some("thumb") => {
            let path = flag(&args, "path")?;
            let time_ms = flag_u64(&args, "time-ms")?;
            let height = flag_u64(&args, "height")? as u32;
            let jpeg = decode_jpeg_path(&path, time_ms, height)?;
            write_stdout(&jpeg)
        }
        Some("probe-audio") => {
            let path = flag(&args, "path")?;
            let info = probe_audio_path(&path)?;
            println!("{}", serde_json::to_string(&info).map_err(|err| err.to_string())?);
            Ok(())
        }
        Some("probe-still") => {
            let path = flag(&args, "path")?;
            let info = probe_still_path(&path)?;
            println!("{}", serde_json::to_string(&info).map_err(|err| err.to_string())?);
            Ok(())
        }
        Some("fetch-audio") => {
            let url = flag(&args, "url")?;
            let info = fetch_audio_url(&url)?;
            println!("{}", serde_json::to_string(&info).map_err(|err| err.to_string())?);
            Ok(())
        }
        Some("suggest") => {
            let mut raw = String::new();
            io::stdin().read_to_string(&mut raw).map_err(|err| err.to_string())?;
            if raw.len() > 200_000 {
                return Err("粗剪请求过大".into());
            }
            let value: serde_json::Value = serde_json::from_str(&raw).map_err(|_| "请求不是 JSON".to_string())?;
            let content = suggest_cut(
                value["baseUrl"].as_str().unwrap_or(""),
                value["model"].as_str().unwrap_or(""),
                value["apiKey"].as_str().unwrap_or(""),
                value["prompt"].as_str().unwrap_or(""),
            )?;
            println!("{}", serde_json::json!({ "content": content }));
            Ok(())
        }
        Some("export") => {
            let project = flag(&args, "project")?;
            let output = flag(&args, "output")?;
            let report = export_project_file(&project, &output)?;
            println!(
                "{}",
                serde_json::to_string(&report).map_err(|err| err.to_string())?
            );
            Ok(())
        }
        _ => Err("用法: sve-media health | probe | frame | thumb | probe-audio | probe-still | fetch-audio | suggest | export".into()),
    }
}

fn write_stdout(bytes: &[u8]) -> Result<(), String> {
    let mut out = io::stdout().lock();
    out.write_all(bytes).map_err(|err| err.to_string())?;
    out.flush().map_err(|err| err.to_string())
}

fn flag(args: &[String], name: &str) -> Result<String, String> {
    let key = format!("--{name}");
    let prefix = format!("--{name}=");
    let mut iter = args.iter();
    while let Some(arg) = iter.next() {
        if arg == &key {
            return iter.next().cloned().ok_or_else(|| format!("缺少 {key}"));
        }
        if let Some(value) = arg.strip_prefix(&prefix) {
            return Ok(value.to_string());
        }
    }
    Err(format!("缺少 {key}"))
}

fn flag_u64(args: &[String], name: &str) -> Result<u64, String> {
    flag(args, name)?
        .parse()
        .map_err(|_| format!("--{name} 不是整数"))
}
