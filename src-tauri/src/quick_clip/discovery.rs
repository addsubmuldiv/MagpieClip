pub(super) use super::nas_wire::{fingerprint, scan, Service};

#[tauri::command]
pub async fn discover_services(window: tauri::WebviewWindow, host: String) -> Result<Vec<Service>, String> {
    super::locations::check_settings(&window)?;
    if let Some(server) = super::nas_wire::lookup(host.trim()).await? { return Ok(vec![server]); }
    tauri::async_runtime::spawn_blocking(move || scan(host.trim())).await
        .map_err(|_| "搜索失败，请重试。")?
}

#[tauri::command]
pub async fn registration_status(window: tauri::WebviewWindow, address: String, ca: String, pin: String) -> Result<bool, String> {
    super::locations::check_settings(&window)?;
    super::nas_wire::registration_status(&address, &ca, &pin).await
}
