//! 由明确的全局快捷键触发。只采信本次前台窗口，不读上一次浮动条的缓存。
use super::*;
use windows::Win32::{Foundation::HGLOBAL, System::{
    DataExchange::{CloseClipboard, GetClipboardData, OpenClipboard, RegisterClipboardFormatW},
    Memory::{GlobalLock, GlobalSize, GlobalUnlock},
}};

fn html_format() -> u32 {
    unsafe { RegisterClipboardFormatW(windows::core::w!("HTML Format")) }
}

// 仅在旧剪贴板为空或仅含纯文本时借用，避免破坏 RTF、文件或应用私有格式。
fn can_restore_text() -> bool {
    use windows::Win32::System::{
        DataExchange::{CountClipboardFormats, EnumClipboardFormats},
        Ole::{CF_LOCALE, CF_OEMTEXT, CF_TEXT, CF_UNICODETEXT},
    };
    unsafe {
        if OpenClipboard(None).is_err() { return false; }
        let count = CountClipboardFormats();
        let mut format = 0;
        let plain = count >= 0 && (0..count).all(|_| {
            format = EnumClipboardFormats(format);
            [CF_TEXT, CF_OEMTEXT, CF_UNICODETEXT, CF_LOCALE]
                .iter().any(|f| f.0 as u32 == format)
        });
        let _ = CloseClipboard();
        plain
    }
}

fn read_html() -> Option<String> {
    // 只在锁内复制字节，离开前释放两层锁；不把外部 HTML 注入 WebView。
    unsafe {
        OpenClipboard(None).ok()?;
        let html = (|| {
            let handle = HGLOBAL(GetClipboardData(html_format()).ok()?.0);
            let len = GlobalSize(handle);
            if !(1..=4_194_304).contains(&len) { return None; }
            let ptr = GlobalLock(handle);
            if ptr.is_null() { return None; }
            let data = std::slice::from_raw_parts(ptr.cast::<u8>(), len);
            let end = data.iter().position(|&b| b==0).unwrap_or(len);
            let result = std::str::from_utf8(&data[..end]).ok().map(str::to_owned);
            let _ = GlobalUnlock(handle);
            result
        })();
        let _ = CloseClipboard();
        html
    }
}

pub(crate) fn clip_selection(app: &AppHandle, draft: &mut crate::quick_clip::Draft) {
    let pid = foreground_pid();
    let window = unsafe { GetForegroundWindow() };
    if pid == 0 || pid == std::process::id() { return; }
    let Some(path) = process_path(pid) else { return };
    if crate::settings::is_blacklisted(app, &path, None) { return; }
    let Ok(aut) = uiautomation::core::UIAutomation::new() else { return };
    draft.app = std::path::Path::new(&path).file_name().unwrap_or_default().to_string_lossy().into_owned();
    let browser = matches!(draft.app.to_ascii_lowercase().as_str(),
        "msedge.exe" | "chrome.exe" | "firefox.exe" | "brave.exe" | "vivaldi.exe" | "opera.exe" | "arc.exe");
    let Some(el) = page_source::clip_focus(&aut, browser) else { return };
    if unsafe { GetForegroundWindow() != window } { return; }
    if el.is_password().unwrap_or(true) { return; }
    let (text, _) = walk_text_selection(&aut, &el);
    let same_window = || unsafe { GetForegroundWindow() == window && foreground_pid() == pid };
    if !same_window() { return; }
    draft.text = text.unwrap_or_default();
    let page = browser.then(|| page_source::document_url(&aut, &el)).flatten();
    if !same_window() {
        draft.text.clear();
        return;
    }
    if !draft.text.trim().is_empty() {
        draft.source = page.clone();
    }

    // 兼容模式只用 Ctrl+Insert，避免在终端发送中断。已有图片、文件、HTML 等不借用。
    if !crate::settings::compat_allows(&crate::settings::current(app), &path) { return; }
    for _ in 0..25 {
        if !non_ctrl_modifier_held() && !ctrl_physically_held() { break; }
        std::thread::sleep(Duration::from_millis(16));
    }
    let before = unsafe { GetClipboardSequenceNumber() };
    if non_ctrl_modifier_held() || ctrl_physically_held() || !can_restore_text() { return; }
    let snapshot = clip_read_text();
    if snapshot.is_none() && unsafe { windows::Win32::System::DataExchange::CountClipboardFormats() } != 0 { return; }
    if !same_window() || super::super::capture_muted() || unsafe { GetClipboardSequenceNumber() } != before { return; }
    let Some(copied) = copy_once(&snapshot, Chord::CtrlInsert, false) else { return };
    let seq = unsafe { GetClipboardSequenceNumber() };
    let html = read_html().unwrap_or_default();
    if clip_read_text().as_deref() != Some(copied.as_str()) || unsafe { GetClipboardSequenceNumber() } != seq { return; }
    if let Ok(mut clipboard) = arboard::Clipboard::new() {
        if unsafe { GetClipboardSequenceNumber() } != seq { return; }
        match snapshot {
            Some(prev) => { let _ = clipboard.set_text(prev); }
            None => { let _ = clipboard.clear(); }
        }
    }
    if same_window() && (draft.text.is_empty() || draft.text.trim() == copied.trim()) {
        draft.text = copied;
        draft.html = html;
        draft.source = page;
    }
}
