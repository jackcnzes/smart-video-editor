mod commands;
pub mod media;

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![
            commands::media_backend,
            commands::probe_media,
            commands::decode_frame,
            commands::decode_thumb,
            commands::read_project_file,
            commands::write_project_file,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
