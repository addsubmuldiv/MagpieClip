// 自动补全仅在用户授权后使用在线模型。Swift 在返回前复制输入，每次调用恰好回调一次。
// 等待不占用数据库锁，超时后到达的回答随发送端一起丢弃。
use std::ffi::{c_char, CStr, CString};
use tokio::sync::oneshot;

extern "C" {
    fn magpie_online_preview(
        input: *const c_char,
        ticket: usize,
        finish: extern "C" fn(usize, *const c_char),
    );
    fn magpie_online_policy(ticket: usize, finish: extern "C" fn(usize, *const c_char));
    fn magpie_online_generate(
        input: *const c_char,
        ticket: usize,
        finish: extern "C" fn(usize, *const c_char),
    );
    fn magpie_ai_settings();
    fn magpie_model_status() -> i32;
    fn magpie_generate(
        input: *const c_char,
        ticket: usize,
        finish: extern "C" fn(usize, *const c_char),
    );
}

extern "C" fn finish(ticket: usize, text: *const c_char) {
    let sender = unsafe { Box::from_raw(ticket as *mut oneshot::Sender<Option<String>>) };
    let message = if text.is_null() {
        None
    } else {
        Some(
            unsafe { CStr::from_ptr(text) }
                .to_string_lossy()
                .into_owned(),
        )
    };
    let _ = sender.send(message);
}

#[tauri::command]
pub fn model_available() -> bool {
    unsafe { magpie_model_status() == 0 }
}

#[tauri::command]
pub fn model_status() -> &'static str {
    match unsafe { magpie_model_status() } {
        0 => "available",
        1 => "deviceNotEligible",
        2 => "appleIntelligenceNotEnabled",
        3 => "modelNotReady",
        5 => "unsupportedOS",
        _ => "unknown",
    }
}

#[tauri::command]
pub async fn generate_answer(prompt: String) -> Result<String, ()> {
    if prompt.len() > 24_000 || !model_available() {
        return Err(());
    }
    let input = CString::new(prompt).map_err(|_| ())?;
    let (sender, receiver) = oneshot::channel::<Option<String>>();
    let ticket = Box::into_raw(Box::new(sender)) as usize;
    unsafe {
        magpie_generate(input.as_ptr(), ticket, finish);
    }
    tokio::time::timeout(std::time::Duration::from_secs(60), receiver)
        .await
        .map_err(|_| ())?
        .map_err(|_| ())?
        .filter(|s| !s.trim().is_empty())
        .ok_or(())
}

#[tauri::command]
pub async fn online_policy() -> Option<serde_json::Value> {
    let (sender, receiver) = oneshot::channel::<Option<String>>();
    unsafe { magpie_online_policy(Box::into_raw(Box::new(sender)) as usize, finish) };
    serde_json::from_str(&receiver.await.ok()??).ok()
}

#[tauri::command]
pub async fn online_generate(prompt: String) -> Result<String, ()> {
    online_request(prompt, false).await?.ok_or(())
}

// 原生面板独立确认，不设置覆盖用户阅读和输入时间的超时。
#[tauri::command]
pub async fn online_preview(prompt: String) -> Result<Option<String>, ()> {
    online_request(prompt, true).await
}

async fn online_request(prompt: String, preview: bool) -> Result<Option<String>, ()> {
    // 单张缩略图最多 2 MB（含 Base64）。原生预览会单独核对文字上限和图片尺寸。
    // 深度研究按模型 token 预算组装完整文本，禁止附件，另由 Swift 核对任务与服务指纹。
    let research = !preview && prompt.starts_with(r#"[{"title":"深度研究要求","#);
    if !research && prompt.len() > 2_024_000 {
        return Err(());
    }
    let input = CString::new(prompt).map_err(|_| ())?;
    let (sender, receiver) = oneshot::channel::<Option<String>>();
    let ticket = Box::into_raw(Box::new(sender)) as usize;
    unsafe {
        if preview {
            magpie_online_preview(input.as_ptr(), ticket, finish);
        } else {
            magpie_online_generate(input.as_ptr(), ticket, finish);
        }
    }
    receiver.await.map_err(|_| ())
}

#[tauri::command]
pub fn ai_settings() {
    unsafe { magpie_ai_settings() }
}

extern "C" {
    fn magpie_recent_work(
        url: *const c_char,
        ticket: usize,
        finish: extern "C" fn(usize, *const c_char),
    );
    fn magpie_research_event(
        action: *const c_char,
        id: *const c_char,
        ticket: usize,
        finish: extern "C" fn(usize, *const c_char),
    );
}

#[tauri::command]
pub async fn recent_work(source: String, query: String, page: Option<u32>) -> Result<serde_json::Value, ()> {
    let url = crate::public_search::recent_url(&source, &query, page.unwrap_or(0)).map_err(|_| ())?;
    let input = CString::new(url.as_str()).map_err(|_| ())?;
    let (tx, rx) = oneshot::channel::<Option<String>>();
    unsafe { magpie_recent_work(input.as_ptr(), Box::into_raw(Box::new(tx)) as usize, finish) }
    serde_json::from_str(&rx.await.map_err(|_| ())?.ok_or(())?).map_err(|_| ())
}

#[tauri::command]
pub async fn research_event(action: String, id: String) -> Result<Option<String>, ()> {
    if id.len() > 40 || !id.bytes().all(|b| b.is_ascii_hexdigit() || b == b'-') {
        return Err(());
    }
    let action = CString::new(action).map_err(|_| ())?;
    let id = CString::new(id).map_err(|_| ())?;
    let (tx, rx) = oneshot::channel::<Option<String>>();
    unsafe {
        magpie_research_event(
            action.as_ptr(),
            id.as_ptr(),
            Box::into_raw(Box::new(tx)) as usize,
            finish,
        )
    }
    rx.await.map_err(|_| ())
}
