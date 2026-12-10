mod caption;
mod commands;
pub mod export;
pub mod media;
pub mod suggest;

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![
            commands::media_backend,
            commands::probe_media,
            commands::decode_frame,
            commands::decode_thumb,
            commands::probe_audio,
            commands::probe_still,
            commands::fetch_remote_audio,
            commands::suggest_cut,
            commands::export_movie,
            commands::read_project_file,
            commands::write_project_file,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
