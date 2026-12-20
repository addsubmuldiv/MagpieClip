//! 快捷摘录独立于浮动条。先读前台选区再建窗，避免焦点被抢走。
//! 初始选区仅在内存中传递。手动编辑后的本机暂存由 drafts 统一管理。
use std::{
    collections::HashMap,
    sync::{
        atomic::{AtomicU64, Ordering},
        LazyLock, Mutex,
    },
};
use tauri::{AppHandle, Emitter, WebviewUrl, WebviewWindowBuilder};

#[derive(Default, serde::Serialize)]
pub(crate) struct Draft {
    pub text: String,
    pub html: String,
    pub source: Option<String>,
    pub app: String,
    folder: String,
    recovery: Option<drafts::Record>,
}
struct Session {
    draft: Option<Draft>,
    target: Option<String>,
    destination: Result<locations::Locations, String>,
}

static SESSIONS: LazyLock<Mutex<HashMap<String, Session>>> = LazyLock::new(Default::default);
static NEXT_ID: AtomicU64 = AtomicU64::new(1);

pub fn forget(label: &str) {
    drafts::forget(label);
    if label.starts_with("quick-clip-") {
        SESSIONS.lock().unwrap().remove(label);
    }
}

mod dav;
mod media;
mod nas_wire;
pub mod discovery;
pub mod service;
pub mod drafts;
pub mod library;
pub mod voice;
mod local;
pub mod locations;

#[tauri::command]
pub fn new_clip(app: AppHandle, target: Option<String>) {
    open_at(app, target)
}
#[tauri::command]
pub fn open_settings(app: AppHandle, page: Option<String>) -> Result<(), String> {
    crate::show_main_window(&app);
    if let Some(page) = page {
        if !matches!(page.as_str(), "model" | "organize" | "storage" | "nas-login" | "clips") {
            return Err("找不到对应的设置页面".into());
        }
        app.emit_to("main", "nav://page", page).map_err(|e| e.to_string())?;
    }
    Ok(())
}

pub fn open(app: AppHandle) {
    open_at(app, None)
}
fn open_at(app: AppHandle, target: Option<String>) {
    if !crate::capture::capture_muted() {
        let _ = launch(app, target, None);
    }
}
fn resume(app: AppHandle, record: drafts::Record) -> Result<(), String> {
    launch(app, record.target.clone(), Some(record))
}
fn launch(
    app: AppHandle,
    target: Option<String>,
    recovery: Option<drafts::Record>,
) -> Result<(), String> {
    let id = NEXT_ID.fetch_add(1, Ordering::Relaxed);
    let label = format!("quick-clip-{id}");
    // 草稿不持有密码。保存时仅复用当前仍连接、地址和账号都相同的 NAS。
    let destination = locations::current(&app).map(|mut target| {
        target.nas = None;
        target
    });
    if let Some(ref record) = recovery {
        if destination.as_ref().map(|loc| loc.identity()).ok().as_ref() != Some(&record.identity) {
            return Err("请切回原知识库，再恢复草稿。".into());
        }
        drafts::reserve(&record.id, &label)?;
    }
    std::thread::spawn(move || {
        let Some(_opening) = drafts::opening(&app) else {
            drafts::forget(&label);
            return;
        };
        let mut draft = Draft {
            recovery,
            ..Draft::default()
        };
        #[cfg(any(windows, target_os = "macos"))]
        if draft.recovery.is_none() && crate::settings::current(&app).capture_enabled {
            // 兼容模式可能暂用剪贴板。并发触发时仍开窗，但不交错复制和恢复。
            static CAPTURE: Mutex<()> = Mutex::new(());
            if let Ok(_guard) = CAPTURE.try_lock() {
                crate::capture::clip_selection(&app, &mut draft);
            }
        }
        draft.folder = destination
            .as_ref()
            .map(|p| target.clone().unwrap_or_else(|| p.label()))
            .unwrap_or_else(|e| e.clone());
        SESSIONS.lock().unwrap().insert(
            label.clone(),
            Session {
                draft: Some(draft),
                target,
                destination,
            },
        );
        let built = WebviewWindowBuilder::new(&app, &label, WebviewUrl::App("clip.html".into()))
            // 让正文编辑器按落点接收图片，尤其是 Windows 的 HTML5 拖放。
            .disable_drag_drop_handler()
            .title(format!("MagpieClip · 快捷摘录 {id}"))
            .inner_size(550., 700.)
            .min_inner_size(360., 420.)
            .center()
            .always_on_top(true)
            .focused(true)
            .build();
        if let Ok(w) = built {
            if let (Ok(pos), Ok(size), Ok(Some(monitor))) =
                (w.outer_position(), w.outer_size(), w.current_monitor())
            {
                let area = monitor.work_area();
                let offset = ((id - 1) % 5) as i32 * (26. * monitor.scale_factor()) as i32;
                let mut pos = pos;
                pos.x = (pos.x + offset)
                    .min(area.position.x + area.size.width as i32 - size.width as i32)
                    .max(area.position.x);
                pos.y = (pos.y + offset)
                    .min(area.position.y + area.size.height as i32 - size.height as i32)
                    .max(area.position.y);
                let _ = w.set_position(pos);
            }
        } else if let Err(e) = built {
            forget(&label);
            eprintln!("[magpieclip] clip window: {e}");
            crate::toast::show_toast(&app, "无法打开摘录窗口", "err");
        }
    });
    Ok(())
}

#[tauri::command]
pub fn clip_draft(window: tauri::WebviewWindow) -> Result<Draft, String> {
    SESSIONS
        .lock()
        .unwrap()
        .get_mut(window.label())
        .and_then(|s| s.draft.take())
        .ok_or_else(|| "请重新打开摘录窗口".into())
}

// 仅接收窗口中用户选择的图片，不接受文件路径。临时文件在本机助手退出后自动清理。
#[tauri::command]
pub async fn clip_image_ocr(window: tauri::WebviewWindow, image: String) -> Result<String, String> {
    use base64::Engine;
    use std::io::Write;
    if !SESSIONS.lock().unwrap().contains_key(window.label()) {
        return Err("请从摘录窗口操作".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let (mime, data) = image.split_once(',').ok_or("图片格式无效")?;
        if data.len() > 3_920_000 {
            return Err("图片过大，请选择较小的图片".to_string());
        }
        let bytes = base64::engine::general_purpose::STANDARD
            .decode(data)
            .map_err(|_| "无法读取图片")?;
        let suffix = match mime {
            "data:image/png;base64" if bytes.starts_with(b"\x89PNG\r\n\x1a\n") => ".png",
            "data:image/jpeg;base64" if bytes.starts_with(b"\xff\xd8\xff") => ".jpg",
            _ => return Err("请选择 PNG 或 JPEG 图片".into()),
        };
        let mut file = tempfile::Builder::new()
            .suffix(suffix)
            .tempfile()
            .map_err(|_| "无法创建临时图片")?;
        file.write_all(&bytes).map_err(|_| "无法写入临时图片")?;
        let path = file.into_temp_path();
        let result = crate::ocr::recognize_file(&path)?;
        Ok(std::iter::once(result.text)
            .chain(result.barcodes)
            .filter(|s| !s.is_empty())
            .collect::<Vec<_>>()
            .join("\n"))
    })
    .await
    .map_err(|_| "本机图片识别未完成")?
}

#[tauri::command]
pub async fn save_clip(
    app: AppHandle,
    window: tauri::WebviewWindow,
    content: String,
    destination: String,
    research: Option<bool>,
    background: Option<bool>,
    allow_research: Option<bool>,
    allow_cross: Option<bool>,
) -> Result<(), String> {
    if content.trim().is_empty() {
        return Err("请填写摘录".into());
    }
    // 只信任建窗时由后端确定的目录，前端不能指定任意文件路径。
    let (mut dir, target) = {
        let sessions = SESSIONS.lock().unwrap();
        let state = sessions.get(window.label()).ok_or("请从摘录窗口操作")?;
        (state.destination.clone()?, state.target.clone())
    };
    if target.clone().unwrap_or_else(|| dir.label()) != destination {
        return Err("保存目录不匹配".into());
    }
    if let Ok(active) = locations::current(&app) {
        if active.prefs.sync_key() == dir.prefs.sync_key() {
            dir.nas = active.nas;
        }
    }
    let allow = (allow_research.unwrap_or(false), allow_cross.unwrap_or(false));
    let message = match target {
        Some(path) => library::save_at(&dir, &path, &content, allow).await?,
        None => dir.save_clip(&content, allow).await?,
    };
    crate::clip_scheduler::changed(&dir);
    if research.unwrap_or(false) {
        library::show(&app);
    } else if background.unwrap_or(false) {
        library::background(&app);
    } else {
        let _ = app.emit_to("library", "clips-changed", ());
    }
    crate::toast::show_toast(&app, &message, "ok");
    Ok(())
}

mod storage;
