//! 知识库整理只需看到模型名。单独管理请求，使关闭预览能真正停止等待远端响应。
use crate::{ai, quick_clip::locations::check, settings};
use futures_util::future::{AbortHandle, Abortable};
use serde_json::{json, Value};
use std::sync::Mutex;
use tauri::{ipc::Channel, AppHandle, WebviewWindow};

static ACTIVE: Mutex<Option<(String, AbortHandle)>> = Mutex::new(None);

#[tauri::command]
pub fn library_model(app: AppHandle, window: WebviewWindow) -> Result<Value, String> {
    check(&window)?;
    let s = settings::current(&app);
    Ok(ai::pick_provider(&s, None)
        .map(|p| {
            json!({
                "id":p.id,"name":p.name,"model":p.model,
                "ready":!p.api_key.trim().is_empty()&&!p.model.trim().is_empty()
            })
        })
        .unwrap_or(Value::Null))
}

#[tauri::command]
pub async fn library_generate(
    app: AppHandle,
    window: WebviewWindow,
    request: String,
    provider: String,
    model: String,
    messages: Vec<Value>,
    channel: Channel<ai::AiEvent>,
) -> Result<(), String> {
    check(&window)?;
    let prefs = settings::current(&app);
    if !ai::pick_provider(&prefs, None).is_some_and(|p| p.id == provider && p.model == model) {
        return Err("模型已更改，请重新确认".into());
    }
    let (handle, reg) = AbortHandle::new_pair();
    if let Some((_, old)) = ACTIVE.lock().unwrap().replace((request.clone(), handle)) {
        old.abort();
    }
    let result = Abortable::new(ai::ai_chat(app, messages, Some(provider), channel), reg).await;
    cancel(Some(&request));
    result.map_err(|_| "已取消生成")?
}

pub fn cancel(request: Option<&str>) {
    let mut active = ACTIVE.lock().unwrap();
    if active
        .as_ref()
        .is_some_and(|(id, _)| request.map_or(true, |r| r == id))
    {
        if let Some((_, old)) = active.take() {
            old.abort();
        }
    }
}
#[tauri::command]
pub fn library_cancel(window: WebviewWindow, request: String) -> Result<(), String> {
    check(&window)?;
    cancel(Some(&request));
    Ok(())
}
