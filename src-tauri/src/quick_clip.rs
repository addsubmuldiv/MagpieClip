//! 快捷摘录独立于浮动条。先读前台选区再建窗，避免焦点被抢走。
//! 草稿仅在内存中传递，绝不放进 URL、日志或持久化设置。
use std::sync::{atomic::{AtomicBool, Ordering}, Mutex};
use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindowBuilder};

#[derive(Default, serde::Serialize)]
pub(crate) struct Draft {
    pub text: String,
    pub html: String,
    pub app: String,
    folder: String,
}
static DRAFT: Mutex<Option<Draft>> = Mutex::new(None);
static OPENING: AtomicBool = AtomicBool::new(false);

fn folder(app: &AppHandle) -> Result<std::path::PathBuf, String> {
    let vault = crate::settings::current(app).obsidian.vault_path;
    let root = if vault.trim().is_empty() {
        app.path().document_dir().map_err(|e| e.to_string())?.join("Magpie")
    } else {
        let root = std::path::PathBuf::from(vault);
        if !root.is_absolute() || !root.is_dir() {
            return Err("请在设置中重新选择可用的 Obsidian 目录".into());
        }
        root
    };
    Ok(root.join("Clips"))
}

pub fn browse(app: AppHandle) {
    std::thread::spawn(move || {
        let result = folder(&app).and_then(|dir| {
            std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
            #[cfg(windows)]
            if crate::paths::open_local_path(dir.display().to_string()) == crate::paths::OPENED_DIR {
                return Ok(());
            }
            #[cfg(target_os = "macos")]
            if std::process::Command::new("open").arg(&dir).spawn().is_ok() {
                return Ok(());
            }
            Err("无法打开摘录目录，请检查保存位置".into())
        });
        if let Err(message) = result {
            crate::toast::show_toast(&app, &message, "err");
        }
    });
}

pub fn open(app: AppHandle) {
    if crate::capture::capture_muted() || OPENING.swap(true, Ordering::AcqRel) { return; }
    std::thread::spawn(move || {
        if let Some(w) = app.get_webview_window("quick-clip") {
            let _ = w.unminimize();
            let _ = w.set_focus();
        } else {
            let mut draft = Draft::default();
            #[cfg(windows)]
            if crate::settings::current(&app).capture_enabled {
                crate::capture::clip_selection(&app, &mut draft);
            }
            draft.folder = folder(&app).map(|p| p.display().to_string()).unwrap_or_else(|e| e);
            *DRAFT.lock().unwrap() = Some(draft);
            if let Err(e) = WebviewWindowBuilder::new(&app, "quick-clip", WebviewUrl::App("clip.html".into()))
                .title("拾趣 · 快捷摘录").inner_size(520., 610.).min_inner_size(360., 420.)
                .center().always_on_top(true).focused(true).build() {
                DRAFT.lock().unwrap().take();
                eprintln!("[magpie] clip window: {e}");
                crate::toast::show_toast(&app, "无法打开摘录窗口", "err");
            }
        }
        OPENING.store(false, Ordering::Release);
    });
}

#[tauri::command]
pub fn clip_draft(window: tauri::WebviewWindow) -> Result<Draft, String> {
    if window.label() != "quick-clip" { return Err("请从摘录窗口操作".into()); }
    DRAFT.lock().unwrap().take().ok_or_else(|| "请重新打开摘录窗口".into())
}

#[tauri::command]
pub async fn save_clip(app: AppHandle, window: tauri::WebviewWindow, content: String, destination: String) -> Result<(), String> {
    if window.label() != "quick-clip" || content.trim().is_empty() { return Err("请填写摘录".into()); }
    let dir = folder(&app)?;
    if dir.display().to_string() != destination { return Err("保存目录已变化，请复制草稿后重新打开摘录".into()); }
    let stamp = chrono::Local::now().format("%Y%m%d-%H%M%S-%3f").to_string();
    storage::write_note(&dir, &stamp, &content).map_err(|e| format!("保存失败，{e}"))?;
    crate::toast::show_toast(&app, "已保存到知识库", "ok");
    Ok(())
}

mod storage;
