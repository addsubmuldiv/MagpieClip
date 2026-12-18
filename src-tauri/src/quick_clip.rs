//! 快捷摘录独立于浮动条。先读前台选区再建窗，避免焦点被抢走。
//! 草稿仅在内存中传递，绝不放进 URL、日志或持久化设置。
use std::{collections::HashMap, sync::{LazyLock, Mutex, atomic::{AtomicU64, Ordering}}};
use tauri::{Emitter,AppHandle, WebviewUrl, WebviewWindowBuilder};

#[derive(Default, serde::Serialize)]
pub(crate) struct Draft {
    pub text: String,
    pub html: String,
    pub app: String,
    folder: String,
}
struct Session {
    draft: Option<Draft>,
    destination: Result<locations::Locations, String>,
}

static SESSIONS: LazyLock<Mutex<HashMap<String, Session>>> = LazyLock::new(Default::default);
static NEXT_ID: AtomicU64 = AtomicU64::new(1);

pub fn forget(label: &str) {
    if label.starts_with("quick-clip-") {
        SESSIONS.lock().unwrap().remove(label);
    }
}

mod dav;
pub mod library;
pub mod locations;

#[tauri::command]
pub fn new_clip(app:AppHandle){open(app)}
#[tauri::command]
pub fn ai_settings(app:AppHandle){
    crate::show_main_window(&app);
    let _=app.emit_to("main","nav://page","model");
}

pub fn open(app: AppHandle) {
    if crate::capture::capture_muted() { return; }
    let id = NEXT_ID.fetch_add(1, Ordering::Relaxed);
    let label = format!("quick-clip-{id}");
    // 草稿不持有密码。保存时仅复用当前仍连接、地址和账号都相同的 NAS。
    let destination = locations::current(&app).map(|mut target| { target.nas = None; target });
    std::thread::spawn(move || {
        let mut draft = Draft::default();
        #[cfg(any(windows,target_os="macos"))]
        if crate::settings::current(&app).capture_enabled {
            // 兼容模式可能暂用剪贴板。并发触发时仍开窗，但不交错复制和恢复。
            static CAPTURE: Mutex<()> = Mutex::new(());
            if let Ok(_guard) = CAPTURE.try_lock() {
                crate::capture::clip_selection(&app, &mut draft);
            }
        }
        draft.folder = destination.as_ref().map(|p| p.label()).unwrap_or_else(|e| e.clone());
        SESSIONS.lock().unwrap().insert(label.clone(), Session { draft: Some(draft), destination });
        let built = WebviewWindowBuilder::new(&app, &label, WebviewUrl::App("clip.html".into()))
            .title(format!("MagpieClip · 快捷摘录 {id}")).inner_size(520., 610.).min_inner_size(360., 420.)
            .center().always_on_top(true).focused(true).build();
        if let Ok(w)=built {
            if let (Ok(pos),Ok(size),Ok(Some(monitor)))=(w.outer_position(),w.outer_size(),w.current_monitor()){
                let area=monitor.work_area();
                let offset=((id-1)%5) as i32 * (26. * monitor.scale_factor()) as i32;
                let mut pos=pos;
                pos.x=(pos.x+offset).min(area.position.x+area.size.width as i32-size.width as i32).max(area.position.x);
                pos.y=(pos.y+offset).min(area.position.y+area.size.height as i32-size.height as i32).max(area.position.y);
                let _=w.set_position(pos);
            }
        } else if let Err(e)=built {
            forget(&label);
            eprintln!("[magpieclip] clip window: {e}");
            crate::toast::show_toast(&app, "无法打开摘录窗口", "err");
        }
    });
}

#[tauri::command]
pub fn clip_draft(window: tauri::WebviewWindow) -> Result<Draft, String> {
    SESSIONS.lock().unwrap().get_mut(window.label()).and_then(|s| s.draft.take())
        .ok_or_else(|| "请重新打开摘录窗口".into())
}

#[tauri::command]
pub async fn save_clip(app: AppHandle, window: tauri::WebviewWindow, content: String, destination: String) -> Result<(), String> {
    if content.trim().is_empty() { return Err("请填写摘录".into()); }
    // 只信任建窗时由后端确定的目录，前端不能指定任意文件路径。
    let mut dir = SESSIONS.lock().unwrap().get(window.label()).ok_or("请从摘录窗口操作")?.destination.clone()?;
    if dir.label()!=destination{return Err("保存目录不匹配".into())}
    if let Ok(active)=locations::current(&app) {
        if active.prefs.address==dir.prefs.address && active.prefs.user==dir.prefs.user {dir.nas=active.nas;}
    }
    let message=dir.save(&content).await?;
    let _=app.emit_to("library","clips-changed",());
    crate::toast::show_toast(&app,&message,"ok");
    Ok(())
}

mod storage;
