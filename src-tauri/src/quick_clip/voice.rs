// 桌面只写单声道 16 kHz PCM。验证草稿恢复和前端传入的完整 WAV，附件归档和转写共用。
use base64::{engine::general_purpose::STANDARD, Engine};

pub(super) fn decode(data: &str) -> Result<Vec<u8>, String> {
    let err = "录音数据无效，请重新录音";
    let encoded = data.strip_prefix("data:audio/wav;base64,").ok_or(err)?;
    if encoded.len() > 16 * 1024 * 1024 {
        return Err(err.into());
    }
    let bytes = STANDARD.decode(encoded).map_err(|_| err)?;
    if bytes.len() <= 44
        || bytes.len() % 2 != 0
        || !bytes.starts_with(b"RIFF")
        || bytes[4..8] != ((bytes.len() - 8) as u32).to_le_bytes()
        || &bytes[8..40] != b"WAVEfmt \x10\0\0\0\x01\0\x01\0\x80\x3e\0\0\0\x7d\0\0\x02\0\x10\0data"
        || bytes[40..44] != ((bytes.len() - 44) as u32).to_le_bytes()
        || bytes[44..].iter().all(|b| *b == 0)
    {
        return Err(err.into());
    }
    Ok(bytes)
}

#[tauri::command]
pub async fn clip_transcribe(
    window: tauri::WebviewWindow,
    recording: String,
) -> Result<String, String> {
    if !super::SESSIONS.lock().unwrap().contains_key(window.label()) {
        return Err("请从摘录窗口操作".into());
    }
    #[cfg(target_os = "macos")]
    return tauri::async_runtime::spawn_blocking(move || transcribe(&recording))
        .await
        .map_err(|_| "转写未完成")?;
    #[cfg(not(target_os = "macos"))]
    {
        let _ = recording;
        Err("此设备暂不支持本机转写，可回听并补充文字。".into())
    }
}

#[cfg(target_os = "macos")]
fn transcribe(recording: &str) -> Result<String, String> {
    use std::{
        ffi::{c_char, CStr, CString},
        io::Write,
        os::unix::ffi::OsStrExt,
    };
    extern "C" {
        fn free(ptr: *mut std::ffi::c_void);
        fn magpie_transcribe(path: *const c_char) -> *mut c_char;
    }
    let mut file = tempfile::Builder::new()
        .suffix(".wav")
        .tempfile()
        .map_err(|_| "暂时无法读取原音")?;
    file.write_all(&decode(recording)?)
        .map_err(|_| "本机空间不足")?;
    let path = CString::new(file.path().as_os_str().as_bytes()).map_err(|_| "暂时无法读取原音")?;
    // Swift 端同步返回 strdup 的 UTF-8 文本，整个调用运行在后台线程。
    let ptr = unsafe { magpie_transcribe(path.as_ptr()) };
    if ptr.is_null() {
        return Err("本机转写暂不可用，请检查语音识别权限或稍后重试。".into());
    }
    let text = unsafe { CStr::from_ptr(ptr).to_string_lossy().into_owned() };
    unsafe { free(ptr.cast()) };
    if text.trim().is_empty() {
        Err("没有识别出文字，可回听后补充。".into())
    } else {
        Ok(text)
    }
}
