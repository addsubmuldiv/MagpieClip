//! 知识库只接收模型名和状态。发送前再次验证任务、服务和模型与用户预览一致。
use crate::{ai, quick_clip::locations::check, settings};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use tauri::{ipc::Channel, AppHandle, WebviewWindow};

// 快捷摘录和编辑页均可预览本次接收图片或文字的模型，不允许摘录窗调用研究任务。
fn check_organizer(window: &WebviewWindow, task: Option<&str>) -> Result<(), String> {
    if window.label().starts_with("quick-clip-") && matches!(task, Some("organize" | "polish")) {
        return Ok(());
    }
    check(window)
}

fn destination(provider: &settings::Provider) -> String {
    let endpoint = format!(
        "{}\n{}",
        provider.base_url.trim_end_matches('/'),
        provider.form
    );
    format!("{:x}", Sha256::digest(endpoint))
}

#[tauri::command]
pub fn library_model(
    app: AppHandle,
    window: WebviewWindow,
    task: Option<String>,
) -> Result<Value, String> {
    // 摘录窗口仅可预览研究模型，发送仍限知识库窗口。
    if !(window.label().starts_with("quick-clip-") && matches!(task.as_deref(), Some("deepResearch" | "research"))) {
        check_organizer(&window, task.as_deref())?;
    }
    let s = settings::current(&app);
    Ok(ai::pick_provider(&s, None, task.as_deref())?
        .map(|p| {
            json!({
                "id":p.id,"name":p.name,"model":p.model,
                "destination":destination(p),
                "ready":!p.api_key.trim().is_empty()&&!p.model.trim().is_empty()
            })
        })
        .unwrap_or(Value::Null))
}

#[tauri::command]
pub fn library_generate(
    app: AppHandle,
    window: WebviewWindow,
    request: String,
    provider: String,
    task: Option<String>,
    destination: Option<String>,
    model: String,
    messages: Vec<Value>,
    channel: Channel<ai::AiEvent>,
) -> Result<(), String> {
    check_organizer(&window, task.as_deref())?;
    let prefs = settings::current(&app);
    let selected = ai::pick_provider(&prefs, None, task.as_deref())?
        .filter(|p| {
            p.id == provider
                && p.model == model
                && destination
                    .as_ref()
                    .map_or(true, |fingerprint| *fingerprint == self::destination(p))
        })
        .ok_or("模型或服务地址已更改，请重新确认")?;
    let limit = (task.as_deref() == Some("deepResearch")).then_some(16_384);
    ai::start(window.label(), request, selected, messages, channel, limit)
}

#[tauri::command]
pub fn library_cancel(window: WebviewWindow, request: String) -> Result<(), String> {
    if !window.label().starts_with("quick-clip-") {
        check(&window)?;
    }
    ai::cancel(window.label(), Some(&request));
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn destination_tracks_service_address_and_protocol_without_key() {
        let mut provider = settings::Provider::default();
        let before = destination(&provider);
        provider.api_key = "changed".into();
        provider.base_url.push('/');
        assert_eq!(destination(&provider), before);
        provider.form = "responses".into();
        let responses = destination(&provider);
        assert_ne!(responses, before);
        provider.base_url = "https://example.org/v1".into();
        assert_ne!(destination(&provider), responses);
    }
}
