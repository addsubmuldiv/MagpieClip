//! 知识库整理只需看到模型名。单独管理请求，使关闭预览能真正停止等待远端响应。
use crate::{ai, quick_clip::locations::check, settings};
use futures_util::future::{AbortHandle, AbortRegistration, Abortable};
use serde_json::{json, Value};
use std::{collections::BTreeMap, sync::Mutex};
use tauri::{ipc::Channel, AppHandle, WebviewWindow};

// 后台整理、批量归类和用户问答可能同时进行。请求结束后才释放编号，
// 即便取消与新请求交错，旧任务也不会清掉新任务的取消句柄。
static ACTIVE: Mutex<BTreeMap<String, AbortHandle>> = Mutex::new(BTreeMap::new());

struct Pending(String);

impl Pending {
    fn register(id: String) -> Result<(Self, AbortRegistration), String> {
        let mut active = ACTIVE.lock().unwrap();
        if active.contains_key(&id) {
            return Err("此任务仍在处理中。".into());
        }
        let (handle, registration) = AbortHandle::new_pair();
        active.insert(id.clone(), handle);
        Ok((Self(id), registration))
    }
}

impl Drop for Pending {
    fn drop(&mut self) {
        ACTIVE.lock().unwrap().remove(&self.0);
    }
}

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
    let (_pending, reg) = Pending::register(request)?;
    let result = Abortable::new(ai::ai_chat(app, messages, Some(provider), channel), reg).await;
    result.map_err(|_| "已取消生成")?
}

pub fn cancel(request: Option<&str>) {
    let handles: Vec<_> = {
        let active = ACTIVE.lock().unwrap();
        match request {
            Some(id) => active.get(id).cloned().into_iter().collect(),
            None => active.values().cloned().collect(),
        }
    };
    for handle in handles {
        handle.abort();
    }
}
#[tauri::command]
pub fn library_cancel(window: WebviewWindow, request: String) -> Result<(), String> {
    check(&window)?;
    cancel(Some(&request));
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cancelling_one_request_does_not_interrupt_others() {
        let (background, first) = Pending::register("batch".into()).unwrap();
        let (_manual, second) = Pending::register("question".into()).unwrap();
        let first = Abortable::new(std::future::pending::<()>(), first);
        let second = Abortable::new(std::future::pending::<()>(), second);
        assert!(!first.is_aborted());
        cancel(Some("batch"));
        assert!(first.is_aborted());
        assert!(!second.is_aborted());
        assert!(Pending::register("batch".into()).is_err());
        drop(background);
        let (_retry, retry) = Pending::register("batch".into()).unwrap();
        let retry = Abortable::new(std::future::pending::<()>(), retry);
        cancel(None);
        assert!(retry.is_aborted() && second.is_aborted());
    }
}
