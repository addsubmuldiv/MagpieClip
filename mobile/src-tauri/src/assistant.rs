// 模型只在用户主动请求时调用。Swift 在返回前复制输入，每次调用恰好回调一次。
// 等待不占用数据库锁，超时后到达的回答随发送端一起丢弃。
use std::ffi::{c_char, CStr, CString};
use tokio::sync::oneshot;

extern "C" {
    fn magpie_online_preview(
        input: *const c_char,
        ticket: usize,
        finish: extern "C" fn(usize, *const c_char),
    );
    fn magpie_ai_settings();
    fn magpie_model_available() -> bool;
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
    unsafe { magpie_model_available() }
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

// 原生面板独立确认，不设置覆盖用户阅读和输入时间的超时。
#[tauri::command]
pub async fn online_preview(prompt: String) -> Result<Option<String>, ()> {
    if prompt.len() > 24000 {
        return Err(());
    }
    let input = CString::new(prompt).map_err(|_| ())?;
    let (sender, receiver) = oneshot::channel::<Option<String>>();
    let ticket = Box::into_raw(Box::new(sender)) as usize;
    unsafe {
        magpie_online_preview(input.as_ptr(), ticket, finish);
    }
    receiver.await.map_err(|_| ())
}

#[tauri::command]
pub fn ai_settings() {
    unsafe { magpie_ai_settings() }
}
