//! 只有本机资料的 ID 通过前端传入，磁盘路径和共享容器由原生端决定。
//! Swift 桥只返回值或复制后的字符串，不保留 Rust 借用。
use crate::store::{self, Capture, Prepared, Store};
use std::{
    ffi::{c_char, CStr, CString},
    path::{Path, PathBuf},
    sync::{Mutex, OnceLock},
};
use tauri::{Manager, State};

extern "C" {
    fn magpie_haptic(kind: u8);
    fn magpie_appearance(mode: u8);
    fn magpie_playback(
        action: *const c_char,
        data: *const u8,
        size: usize,
        position: f64,
        ticket: usize,
        callback: extern "C" fn(usize, *const c_char),
    );
    fn magpie_pick_images(
        files: bool,
        limit: u8,
        folder: *const c_char,
        ticket: usize,
        callback: extern "C" fn(usize, *const c_char),
    );
    fn magpie_voice(
        file: bool,
        folder: *const c_char,
        ticket: usize,
        callback: extern "C" fn(usize, *const c_char),
    );
    fn magpie_ocr(data: *const u8, len: usize) -> *mut c_char;
    fn magpie_share_dir() -> *mut c_char;
    fn magpie_make_jpeg(source: *const c_char, dest: *const c_char) -> bool;
    fn magpie_quick_entry() -> u8;
    fn magpie_source_action(
        input: *const c_char,
        action: u8,
        ticket: usize,
        finish: extern "C" fn(usize, bool),
    );
}

#[tauri::command]
async fn haptic(app: tauri::AppHandle, kind: String) -> Result<(), ()> {
    let kind = match kind.as_str() {
        "tap" => 0,
        "selection" => 1,
        "success" => 2,
        _ => return Err(()),
    };
    let (tx, rx) = tokio::sync::oneshot::channel();
    app.run_on_main_thread(move || {
        unsafe { magpie_haptic(kind) };
        let _ = tx.send(());
    })
    .map_err(|_| ())?;
    rx.await.map_err(|_| ())
}

#[tauri::command]
fn native_appearance(theme: &str) {
    let mode = match theme {
        "light" => 1,
        "dark" => 2,
        _ => 0,
    };
    unsafe { magpie_appearance(mode) }
}

fn incoming() -> Option<PathBuf> {
    let ptr = unsafe { magpie_share_dir() };
    if ptr.is_null() {
        return None;
    }
    let path = unsafe { CStr::from_ptr(ptr) }
        .to_string_lossy()
        .into_owned();
    unsafe {
        libc::free(ptr.cast());
    }
    Some(path.into())
}

fn convert(src: &Path, dest: &Path) -> store::Result<()> {
    let from = CString::new(src.as_os_str().as_encoded_bytes())?;
    let to = CString::new(dest.as_os_str().as_encoded_bytes())?;
    if !unsafe { magpie_make_jpeg(from.as_ptr(), to.as_ptr()) } {
        return Err("转换失败".into());
    }
    Ok(())
}

// 设备锁定或空间不足时打开数据库可能失败。保留页面，下一次重试再打开。
struct Inbox {
    root: PathBuf,
    store: OnceLock<Mutex<Store>>,
    init: Mutex<()>,
    picked: Mutex<Option<tempfile::TempDir>>,
}
type Db<'a> = State<'a, Inbox>;
impl Inbox {
    fn open(&self) -> Result<&Mutex<Store>, String> {
        let _lock = self.init.lock().map_err(|_| "请重新打开应用")?;
        if self.store.get().is_none() {
            let store =
                Store::open(self.root.clone(), incoming()).map_err(|_| "暂时无法打开收件箱")?;
            let _ = self.store.set(Mutex::new(store));
        }
        self.store.get().ok_or_else(|| "暂时无法打开收件箱".into())
    }
}
fn with<T>(db: &Db<'_>, f: impl FnOnce(&Store) -> store::Result<T>) -> Result<T, String> {
    let store = db.open()?.lock().map_err(|_| "请重新打开应用")?;
    f(&store).map_err(|_| "未能处理这条记录，请检查图片和本机剩余空间后重试".into())
}
static APP: OnceLock<tauri::AppHandle> = OnceLock::new();

#[no_mangle]
pub extern "C" fn magpie_signal_quick() {
    if let Some(window) = APP.get().and_then(|app| app.get_webview_window("main")) {
        let _ = window.eval("window.dispatchEvent(new Event('magpie-quick'))");
    }
}

#[tauri::command]
fn quick_entry() -> u8 {
    unsafe { magpie_quick_entry() }
}

#[tauri::command]
async fn stage_image(db: Db<'_>, request: tauri::ipc::Request<'_>) -> Result<(), String> {
    let id = request
        .headers()
        .get("x-capture-id")
        .and_then(|v| v.to_str().ok())
        .ok_or("请选择图片")?;
    let index = request
        .headers()
        .get("x-image-index")
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.parse().ok())
        .ok_or("请选择图片")?;
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err("无法读取图片".into());
    };
    with(&db, |s| s.stage(id, index, bytes))
}

#[tauri::command]
async fn accept(db: Db<'_>, capture: Capture) -> Result<(), String> {
    with(&db, |s| s.accept(&capture))
}

#[tauri::command]
async fn recover(db: Db<'_>) -> Result<(Vec<String>, Vec<String>), String> {
    with(&db, Store::recover)
}

#[tauri::command]
async fn submitted(db: Db<'_>, id: String) -> Result<bool, String> {
    with(&db, |s| s.submitted(&id))
}

#[tauri::command]
async fn receipt(db: Db<'_>, id: String) -> Result<Capture, String> {
    with(&db, |s| s.receipt(&id))
}

#[tauri::command]
async fn repair(
    db: Db<'_>,
    id: String,
    replacement: Option<String>,
    count: usize,
    markdown: Option<String>,
) -> Result<Prepared, String> {
    with(&db, |s| {
        s.repair(
            &id,
            replacement.as_deref(),
            count,
            markdown.as_deref(),
            convert,
        )
    })
}

#[tauri::command]
async fn source_action(url: String, action: String) -> Result<(), ()> {
    let kind = match action.as_str() {
        "open" => 0,
        "copy" => 1,
        "share" => 2,
        _ => return Err(()),
    };
    let input = CString::new(url).map_err(|_| ())?;
    let (tx, rx) = tokio::sync::oneshot::channel::<bool>();
    extern "C" fn finish(ticket: usize, ok: bool) {
        let sender = unsafe { Box::from_raw(ticket as *mut tokio::sync::oneshot::Sender<bool>) };
        let _ = sender.send(ok);
    }
    // Swift 在调用期间复制字符串，并在主线程仅回调一次。
    unsafe {
        magpie_source_action(
            input.as_ptr(),
            kind,
            Box::into_raw(Box::new(tx)) as usize,
            finish,
        );
    }
    rx.await.map_err(|_| ())?.then_some(()).ok_or(())
}

#[tauri::command]
async fn prepare(db: Db<'_>, id: String) -> Result<Prepared, String> {
    with(&db, |s| s.prepare(&id, convert))
}

#[tauri::command]
async fn commit(db: Db<'_>, id: String, markdown: String) -> Result<(), String> {
    with(&db, |s| {
        let entry = s.prepare(&id, convert)?;
        s.commit(&entry, &markdown)
    })
}

#[tauri::command]
async fn library_usage(db: Db<'_>) -> Result<store::LibraryUsage, String> {
    with(&db, Store::usage)
}

#[tauri::command]
async fn library_page(
    db: Db<'_>,
    offset: u32,
) -> Result<Vec<(String, String, String, String)>, String> {
    with(&db, |store| store.page(offset)).map(|rows| {
        rows.into_iter()
            .map(|(id, raw, v)| {
                let memory = store::memory_version(&raw);
                (id, raw, v, memory)
            })
            .collect()
    })
}

#[tauri::command]
async fn update_note(
    db: Db<'_>,
    id: String,
    version: String,
    raw: String,
) -> Result<(String, String), String> {
    with(&db, |store| store.update(&id, &version, &raw)).map(|v| (v, store::memory_version(&raw)))
}

#[tauri::command]
async fn attachment(db: Db<'_>, name: String) -> Result<tauri::ipc::Response, String> {
    with(&db, |s| s.attachment(&name)).map(tauri::ipc::Response::new)
}

#[tauri::mobile_entry_point]
pub fn run() {
    tauri::Builder::default()
        .setup(|app| {
            let _ = APP.set(app.handle().clone());
            let root = app.path().app_data_dir()?;
            app.manage(Inbox {
                root,
                store: OnceLock::new(),
                init: Mutex::new(()),
                picked: Mutex::new(None),
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            haptic,
            native_appearance,
            nas_status,
            nas_lookup,
            nas_connect,
            nas_action,
            quick_entry,
            pick_images,
            picked_image,
            clear_picked,
            voice_capture,
            recording_playback,
            drop_audio,
            recognize_text,
            crate::assistant::ai_settings,
            crate::assistant::model_available,
            crate::assistant::generate_answer,
            crate::assistant::online_preview,
            stage_image,
            accept,
            recover,
            receipt,
            submitted,
            repair,
            source_action,
            prepare,
            commit,
            library_usage,
            library_page,
            update_note,
            attachment
        ])
        .run(tauri::generate_context!())
        .expect("启动失败");
}

// 通过序号逐个取回图片，避免大批选图一次占用数百 MB 的消息缓冲区。
#[tauri::command]
async fn pick_images(db: Db<'_>, from_files: bool, limit: u8) -> Result<Vec<String>, String> {
    if !(1..=8).contains(&limit) {
        return Err("图片数量无效".into());
    }
    let dir = tempfile::tempdir().map_err(|_| "请检查本机可用空间")?;
    let path =
        CString::new(dir.path().as_os_str().as_encoded_bytes()).map_err(|_| "无法打开图片")?;
    let (tx, rx) = tokio::sync::oneshot::channel::<Option<String>>();
    unsafe {
        magpie_pick_images(
            from_files,
            limit,
            path.as_ptr(),
            Box::into_raw(Box::new(tx)) as usize,
            finish_text,
        )
    }
    let reply = rx.await.ok().flatten().ok_or("无法读取图片")?;
    let types: Vec<String> = serde_json::from_str(&reply).map_err(|_| "无法读取图片")?;
    *db.picked.lock().map_err(|_| "请稍后重试")? = Some(dir);
    Ok(types)
}

#[tauri::command]
async fn picked_image(db: Db<'_>, index: u8) -> Result<tauri::ipc::Response, String> {
    let guard = db.picked.lock().map_err(|_| "请稍后重试")?;
    let dir = guard.as_ref().ok_or("请重新选择图片")?;
    std::fs::read(dir.path().join(index.to_string()))
        .map(tauri::ipc::Response::new)
        .map_err(|_| "无法读取图片".into())
}

#[tauri::command]
fn clear_picked(db: Db<'_>) -> Result<(), String> {
    db.picked.lock().map_err(|_| "请稍后重试")?.take();
    Ok(())
}

type TextSender = tokio::sync::oneshot::Sender<Option<String>>;
extern "C" fn finish_text(ticket: usize, value: *const c_char) {
    let tx = unsafe { Box::from_raw(ticket as *mut TextSender) };
    let _ = tx.send((!value.is_null()).then(|| {
        unsafe { CStr::from_ptr(value) }
            .to_string_lossy()
            .into_owned()
    }));
}

#[tauri::command]
async fn voice_capture(db: Db<'_>, file: bool) -> Result<Option<serde_json::Value>, String> {
    let dir = tempfile::tempdir().map_err(|_| "请检查本机可用空间")?;
    let path =
        CString::new(dir.path().as_os_str().as_encoded_bytes()).map_err(|_| "无法打开录音")?;
    let (tx, rx) = tokio::sync::oneshot::channel::<Option<String>>();
    unsafe {
        magpie_voice(
            file,
            path.as_ptr(),
            Box::into_raw(Box::new(tx)) as usize,
            finish_text,
        )
    }
    let reply = rx.await.ok().flatten().ok_or("请稍后重试")?;
    if reply.is_empty() {
        return Ok(None);
    }
    #[derive(serde::Deserialize)]
    struct Voice {
        text: String,
        ext: String,
    }
    let result: Voice = serde_json::from_str(&reply).map_err(|_| "无法读取录音")?;
    if !crate::media::audio_ext(&result.ext) {
        return Err("不支持这种录音".into());
    }
    let audio = with(&db, |s| {
        s.stage_audio(
            &dir.path().join(format!("voice.{}", result.ext)),
            &result.ext,
        )
    })?;
    Ok(Some(serde_json::json!({"text":result.text,"file":audio})))
}
#[tauri::command]
async fn recording_playback(
    db: Db<'_>,
    action: String,
    name: Option<String>,
    draft: Option<bool>,
    position: Option<f64>,
) -> Result<serde_json::Value, String> {
    let audio = if action == "open" {
        let name = name
            .filter(|v| crate::media::is_audio(v))
            .ok_or("请选择录音")?;
        with(&db, |s| {
            if draft == Some(true) {
                s.draft_audio(&name)
            } else {
                s.attachment(&name)
            }
        })?
    } else {
        Vec::new()
    };
    let command = CString::new(action).map_err(|_| "播放操作无效")?;
    let (tx, rx) = tokio::sync::oneshot::channel::<Option<String>>();
    unsafe {
        magpie_playback(
            command.as_ptr(),
            audio.as_ptr(),
            audio.len(),
            position.unwrap_or_default(),
            Box::into_raw(Box::new(tx)) as usize,
            finish_text,
        )
    }
    drop(audio);
    let reply = rx.await.ok().flatten().ok_or("未能播放原音")?;
    serde_json::from_str(&reply).map_err(|_| "无法获取播放进度".into())
}
#[tauri::command]
async fn drop_audio(db: Db<'_>, name: String) -> Result<(), String> {
    with(&db, |s| s.drop_audio(&name))
}

#[tauri::command]
async fn recognize_text(request: tauri::ipc::Request<'_>) -> Result<String, ()> {
    let tauri::ipc::InvokeBody::Raw(data) = request.body() else {
        return Err(());
    };
    if data.is_empty() || data.len() > store::MAX_IMAGE {
        return Err(());
    }
    let image = data.clone();
    tauri::async_runtime::spawn_blocking(move || unsafe {
        let ptr = magpie_ocr(image.as_ptr(), image.len());
        if ptr.is_null() {
            return Err(());
        }
        let text = CStr::from_ptr(ptr).to_string_lossy().into_owned();
        libc::free(ptr.cast());
        Ok(text)
    })
    .await
    .map_err(|_| ())?
}

use crate::{
    nas::{self, Profile},
    nas_wire,
};
static SYNC: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
static LAST: Mutex<Option<(String, String)>> = Mutex::new(None);
const KEY_ERROR: &str = "请解锁 iPhone 后重试读取 NAS 登录信息";
extern "C" {
    fn magpie_nas_load() -> *mut c_char;
    fn magpie_nas_save(data: *const c_char) -> bool;
    fn magpie_nas_password(ticket: usize, callback: extern "C" fn(usize, *const c_char));
}
fn profile() -> Result<Option<Profile>, String> {
    let ptr = unsafe { magpie_nas_load() };
    if ptr.is_null() {
        return Err(KEY_ERROR.into());
    }
    let data = unsafe { CStr::from_ptr(ptr) }.to_bytes().to_vec();
    unsafe { libc::free(ptr.cast()) }
    if data.is_empty() {
        return Ok(None);
    }
    serde_json::from_slice(&data)
        .map(Some)
        .map_err(|_| KEY_ERROR.into())
}
fn persist(profile: Option<&Profile>) -> Result<(), String> {
    let s = profile
        .map(serde_json::to_string)
        .transpose()
        .map_err(|_| KEY_ERROR)?
        .unwrap_or_default();
    let text = CString::new(s).map_err(|_| KEY_ERROR)?;
    if unsafe { magpie_nas_save(text.as_ptr()) } {
        Ok(())
    } else {
        Err(KEY_ERROR.into())
    }
}
#[tauri::command]
async fn nas_status(db: Db<'_>) -> Result<nas::Status, String> {
    nas::status(db.open()?, profile()?.as_ref())
}
#[tauri::command]
async fn nas_lookup(host: String) -> Result<nas_wire::Service, String> {
    if host.trim().is_empty() {
        return Err("请输入 NAS 地址".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        nas_wire::scan(host.trim())?
            .into_iter()
            .next()
            .ok_or_else(|| String::from("未找到 NAS，请检查地址和局域网权限"))
    })
    .await
    .map_err(|_| "请稍后再试")?
}
#[tauri::command]
async fn nas_connect(
    db: Db<'_>,
    host: String,
    address: String,
    pin: String,
    account: String,
    pull: bool,
    include: bool,
) -> Result<(), String> {
    let _guard = SYNC.lock().await;
    if profile()?.is_some() {
        return Err("请先断开现有连接".into());
    }
    let server = nas_lookup(host).await?;
    if server.address != address || server.fingerprint != pin {
        return Err("服务器已变化，请重新核对指纹".into());
    }
    let (tx, rx) = tokio::sync::oneshot::channel::<Option<String>>();
    unsafe { magpie_nas_password(Box::into_raw(Box::new(tx)) as usize, finish_text) }
    let pass = rx.await.ok().flatten().ok_or("已取消登录")?;
    if pass.is_empty() {
        return Err("请输入密码".into());
    }
    let p = Profile::login(&address, &server.ca, account.trim(), &pass, pull).await?;
    let result = persist(Some(&p)).and_then(|_| nas::bind(db.open()?, Some(&p), include));
    if result.is_err() {
        let _ = persist(None);
        let _ = p.remote()?.logout().await;
    }
    result
}
#[tauri::command]
async fn nas_action(db: Db<'_>, action: String, id: Option<String>) -> Result<bool, String> {
    let _guard = SYNC.lock().await;
    let Some(p) = profile()? else {
        return Ok(false);
    };
    let store = db.open()?;
    if action == "disconnect" {
        p.remote()?.logout().await?;
        nas::bind(store, None, false)?;
        persist(None)?;
        return Ok(false);
    }
    nas::bind(store, Some(&p), action == "include")?;
    let revision = p.remote()?.revision().await?;
    let key = (p.scope(), revision);
    if action == "auto"
        && nas::status(store, Some(&p))?.pending == 0
        && LAST.lock().unwrap().as_ref() == Some(&key)
    {
        return Ok(false);
    }
    let changed = nas::synchronize(
        store,
        &p,
        if action == "resolve" {
            id.as_deref()
        } else {
            None
        },
    )
    .await?;
    *LAST.lock().unwrap() = Some(key);
    Ok(changed)
}
