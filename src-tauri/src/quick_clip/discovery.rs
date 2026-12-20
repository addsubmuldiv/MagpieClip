pub(super) use super::nas_wire::{fingerprint, server_ip, scan, Service};

#[tauri::command]
pub async fn discover_services(window: tauri::WebviewWindow, host: String) -> Result<Vec<Service>, String> {
    super::locations::check_settings(&window)?;
    tauri::async_runtime::spawn_blocking(move || scan(host.trim())).await
        .map_err(|_| "搜索失败，请重试。")?
}
