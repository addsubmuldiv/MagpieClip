//! 未改动的选区只在内存中。用户编辑后才写入按库隔离的本机草稿，
//! 不写入 Markdown 目录，不包含凭据。每个窗口独占自己的草稿编号。
use super::{locations, SESSIONS};
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, HashMap, HashSet},
    fs,
    io::Write,
    path::{Path, PathBuf},
    sync::{LazyLock, Mutex},
};
use tauri::{AppHandle, Emitter, Manager, WebviewWindow};

#[derive(Clone, Serialize, Deserialize)]
pub struct Record {
    pub id: String,
    pub identity: String,
    name: String,
    version: String,
    values: BTreeMap<String, String>,
    pub target: Option<String>,
    updated: i64,
}

#[derive(Default)]
struct Windows {
    ready: HashSet<String>,
    // 正在编辑的窗口独占编号，防止同时恢复后互相覆盖。
    owner: HashMap<String, String>,
    quitting: bool,
}

static WINDOWS: LazyLock<Mutex<Windows>> = LazyLock::new(Default::default);
static DISK: Mutex<()> = Mutex::new(());

// Windows 安装器可能直接结束进程，macOS 的重启也可能绕过 ExitRequested。
// 在更新开始前检查编辑窗口，安装期间不能再创建一个来不及保存的窗口。
static INSTALL: std::sync::RwLock<()> = std::sync::RwLock::new(());
pub(super) fn opening(app: &AppHandle) -> Option<std::sync::RwLockReadGuard<'static, ()>> {
    let guard = INSTALL.try_read().ok();
    if guard.is_none() {
        crate::toast::show_toast(app, "正在安装更新，请稍后再打开摘录。", "err");
    }
    guard
}

pub fn begin_install(app: &AppHandle) -> Result<std::sync::RwLockWriteGuard<'static, ()>, String> {
    let guard = INSTALL.try_write().map_err(|_| "请等待窗口打开后再试")?;
    if app
        .webview_windows()
        .iter()
        .any(|(k, w)| (k == "library" && w.is_visible().unwrap_or(true)) || k.starts_with("quick-clip-"))
    {
        return Err("安装会重启应用，请先保存草稿并关闭摘录和知识库窗口。".into());
    }
    Ok(guard)
}
const LIMIT: u64 = 56 * 1024 * 1024;

pub(super) fn forget(label: &str) {
    let mut windows = WINDOWS.lock().unwrap();
    windows.ready.remove(label);
    windows.owner.retain(|_, owner| owner != label);
}

pub fn guard_close(window: &tauri::Window) -> bool {
    if !WINDOWS.lock().unwrap().ready.contains(window.label()) {
        return false;
    }
    let _ = window.emit_to(window.label(), "draft-close", ());
    true
}

pub fn guard_exit(app: &AppHandle) -> bool {
    let labels = {
        let mut windows = WINDOWS.lock().unwrap();
        if windows.ready.is_empty() {
            return false;
        }
        windows.quitting = true;
        windows.ready.clone()
    };
    for label in labels {
        if let Some(w) = app.get_webview_window(&label) {
            let _ = w.unminimize();
            let _ = w.show();
        }
        let _ = app.emit_to(&label, "draft-close", ());
    }
    true
}

#[tauri::command]
pub async fn draft_close(
    app: AppHandle,
    window: WebviewWindow,
    cancel: bool,
) -> Result<(), String> {
    let label = window.label();
    if label != "library" && !label.starts_with("quick-clip-") {
        return Err("请从摘录或知识库窗口操作".into());
    }
    if cancel {
        WINDOWS.lock().unwrap().quitting = false;
        return Ok(());
    }
    window.destroy().map_err(|_| "关闭窗口失败，请重试")?;
    forget(label);
    let quit = {
        let mut windows = WINDOWS.lock().unwrap();
        let quit = windows.quitting && windows.ready.is_empty();
        if quit {
            windows.quitting = false;
        }
        quit
    };
    let _ = app.emit_to("library", "drafts-changed", ());
    if quit {
        app.exit(0);
    }
    Ok(())
}

struct Store {
    identity: String,
    dir: PathBuf,
    automatic: bool,
}
impl Store {
    fn open(app: &AppHandle, w: &WebviewWindow) -> Result<Self, String> {
        let loc = if w.label() == "library" {
            locations::current(app)?
        } else {
            SESSIONS
                .lock()
                .unwrap()
                .get(w.label())
                .ok_or("请从摘录或知识库操作")?
                .destination
                .clone()?
        };
        Self::for_location(app, &loc)
    }
    fn for_location(app: &AppHandle, loc: &locations::Locations) -> Result<Self, String> {
        let identity = loc.identity();
        let dir = app
            .path()
            .app_local_data_dir()
            .map_err(|_| "无法找到本机数据目录")?
            .join("drafts")
            .join(&identity);
        Ok(Self {
            dir,
            identity,
            automatic: loc.prefs.mode != locations::Mode::Nas,
        })
    }
    fn verify(&self, identity: &str) -> Result<(), String> {
        if self.identity != identity {
            return Err("存储位置或账号已变化，请切回原知识库。".into());
        }
        Ok(())
    }
    fn enabled(&self) -> bool {
        match fs::read(self.dir.join("preference")) {
            Ok(bytes) => bytes == b"1",
            Err(e) => self.automatic && e.kind() == std::io::ErrorKind::NotFound,
        }
    }
    fn file(&self, id: &str) -> Result<PathBuf, String> {
        if id.len() != 32 || !id.bytes().all(|v| v.is_ascii_hexdigit()) {
            return Err("草稿编号无效".into());
        }
        Ok(self.dir.join(format!("{id}.json")))
    }
    fn write(&self, path: &Path, data: &[u8]) -> Result<(), String> {
        if data.len() as u64 > LIMIT {
            return Err("草稿过大，请先导出文件或拆分内容。".into());
        }
        let err = "无法写入本机草稿，请检查磁盘空间和文件夹权限。";
        fs::create_dir_all(&self.dir).map_err(|_| err)?;
        let mut tmp = tempfile::NamedTempFile::new_in(&self.dir).map_err(|_| err)?;
        tmp.write_all(data).map_err(|_| err)?;
        tmp.as_file().sync_all().map_err(|_| err)?;
        tmp.persist(path).map_err(|_| err)?;
        Ok(())
    }
    fn save(&self, row: &Record) -> Result<(), String> {
        self.verify(&row.identity)?;
        if !self.enabled() {
            return Err("本机暂存已关闭，可在草稿箱开启。".into());
        }
        self.write(
            &self.file(&row.id)?,
            &serde_json::to_vec(row).map_err(|_| "无法写入草稿")?,
        )
    }
    fn read(&self, id: &str) -> Result<Record, String> {
        let file = self.file(id)?;
        let err = "无法读取草稿。";
        let meta = fs::symlink_metadata(&file).map_err(|_| err)?;
        if !meta.is_file() || meta.len() > LIMIT {
            return Err(err.into());
        }
        let row: Record =
            serde_json::from_slice(&fs::read(file).map_err(|_| err)?).map_err(|_| err)?;
        if row.id != id {
            return Err(err.into());
        }
        self.verify(&row.identity)?;
        Ok(row)
    }
    fn delete(&self, id: &str) -> Result<(), String> {
        match fs::remove_file(self.file(id)?) {
            Ok(_) => Ok(()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(_) => Err("无法清除本机草稿，请在草稿箱重试。".into()),
        }
    }
}
fn claim(id: &str, label: &str) -> Result<(), String> {
    let mut windows = WINDOWS.lock().unwrap();
    if let Some(owner) = windows.owner.get(id) {
        if owner != label {
            return Err("此草稿已在其他窗口编辑。".into());
        }
    }
    windows.owner.insert(id.into(), label.into());
    Ok(())
}
pub(super) fn reserve(id: &str, label: &str) -> Result<(), String> {
    claim(id, label)
}

#[tauri::command]
pub fn draft_options(
    app: AppHandle,
    window: WebviewWindow,
    enabled: Option<bool>,
    identity: Option<String>,
) -> Result<serde_json::Value, String> {
    // 设置窗仅读写当前库的偏好，不能注册为草稿编辑器，否则关闭设置时会阻止退出。
    let store = if window.label() == "main" {
        Store::for_location(&app, &locations::current(&app)?)?
    } else {
        if window.label() != "library" && !window.label().starts_with("quick-clip-") {
            return Err("请从摘录或知识库操作".into());
        }
        let mut windows = WINDOWS.lock().unwrap();
        // 退出确认期间打开的新窗口未参与本次确认，不能在它日后关闭时补执行退出。
        if windows.ready.insert(window.label().to_owned()) {
            windows.quitting = false;
        }
        drop(windows);
        Store::open(&app, &window)?
    };
    if let Some(enabled) = enabled {
        locations::check_settings(&window)?;
        store.verify(identity.as_deref().unwrap_or_default())?;
        let _lock = DISK.lock().unwrap();
        store.write(
            &store.dir.join("preference"),
            if enabled { b"1" } else { b"0" },
        )?;
        let _ = app.emit("draft-options-changed", ());
    }

    Ok(serde_json::json!({"identity":store.identity,"enabled":store.enabled()}))
}

#[tauri::command]
pub async fn draft_store(
    app: AppHandle,
    window: WebviewWindow,
    mut record: Record,
) -> Result<(), String> {
    let store = Store::open(&app, &window)?;
    record.target = if window.label() == "library" {
        if record.name.is_empty() || record.version.is_empty() {
            return Err("缺少原笔记信息".into());
        }
        None
    } else {
        record.name.clear();
        record.version.clear();
        SESSIONS
            .lock()
            .unwrap()
            .get(window.label())
            .ok_or("窗口已关闭")?
            .target
            .clone()
    };
    record.updated = chrono::Utc::now().timestamp_millis();
    let label = window.label().to_owned();
    tauri::async_runtime::spawn_blocking(move || {
        let _lock = DISK.lock().unwrap();
        store.file(&record.id)?;
        claim(&record.id, &label)?;
        store.save(&record)
    })
    .await
    .map_err(|_| "无法保存本机草稿")??;
    let _ = app.emit_to("library", "drafts-changed", ());
    Ok(())
}
#[tauri::command]
pub fn draft_delete(
    app: AppHandle,
    window: WebviewWindow,
    identity: String,
    id: String,
) -> Result<(), String> {
    let store = Store::open(&app, &window)?;
    store.verify(&identity)?;
    let _lock = DISK.lock().unwrap();
    claim(&id, window.label())?;
    let result = store.delete(&id);
    WINDOWS.lock().unwrap().owner.remove(&id);
    let _ = app.emit_to("library", "drafts-changed", ());
    result
}
// 草稿窗口关闭时只统计文件，避免每次自动暂存都把所有图片读回内存。
fn list(store: Store, summary: bool) -> Result<serde_json::Value, String> {
    let mut rows = Vec::new();
    let mut count = 0;
    let mut skipped = 0;
    if store.dir.try_exists().map_err(|_| "无法读取本机草稿")? {
        for entry in fs::read_dir(&store.dir).map_err(|_| "无法读取本机草稿")? {
            let file = entry.map_err(|_| "无法读取本机草稿")?.file_name();
            let Some(id) = file.to_str().and_then(|v| v.strip_suffix(".json")) else {
                continue;
            };
            if store.file(id).is_err() {
                continue;
            }
            count += 1;
            if summary {
                continue;
            }
            let Ok(row) = store.read(id) else {
                skipped += 1;
                continue;
            };
            let active = WINDOWS
                .lock()
                .unwrap()
                .owner
                .get(id)
                .is_some_and(|owner| owner != "library");
            let title = row
                .values
                .get("title")
                .filter(|v| !v.trim().is_empty())
                .or_else(|| row.values.get("body"))
                .map(String::as_str)
                .unwrap_or_default()
                .chars()
                .take(90)
                .collect::<String>();
            rows.push(serde_json::json!({
                "id":row.id, "title":title, "updated":row.updated,
                "active":active, "editing":!row.name.is_empty()
            }));
        }
    }
    Ok(serde_json::json!({
        "identity":store.identity, "enabled":store.enabled(),
        "rows":rows, "count":count, "skipped":skipped
    }))
}

#[tauri::command]
pub async fn draft_list(
    app: AppHandle,
    window: WebviewWindow,
    summary: Option<bool>,
) -> Result<serde_json::Value, String> {
    locations::check(&window)?;
    let store = Store::open(&app, &window)?;
    tauri::async_runtime::spawn_blocking(move || list(store, summary.unwrap_or(false)))
        .await
        .map_err(|_| "无法读取草稿")?
}

#[tauri::command]
pub fn draft_resume(
    app: AppHandle,
    window: WebviewWindow,
    identity: String,
    id: String,
) -> Result<Option<Record>, String> {
    locations::check(&window)?;
    let store = Store::open(&app, &window)?;
    store.verify(&identity)?;
    let _lock = DISK.lock().unwrap();
    let row = store.read(&id)?;
    if row.name.is_empty() {
        super::resume(app, row)?;
        Ok(None)
    } else {
        Ok(Some(row))
    }
}

#[tauri::command]
pub async fn draft_export(window: WebviewWindow, content: String) -> Result<bool, String> {
    if window.label() != "library" && !SESSIONS.lock().unwrap().contains_key(window.label()) {
        return Err("请从摘录窗口操作".into());
    }
    let Some(file) = rfd::AsyncFileDialog::new()
        .set_title("导出草稿副本")
        .set_file_name("草稿.md")
        .save_file()
        .await
    else {
        return Ok(false);
    };
    let root = file.path().parent().ok_or("导出目录无效")?;
    let dest = locations::Locations {
        local: root.to_owned(),
        prefs: locations::Preferences {
            local: Some(root.to_owned()),
            ..Default::default()
        },
        nas: None,
    };
    let content =
        super::library::attachments::externalize(&dest, false, "draft.md", &content).await?;
    let mut out = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(file.path())
        .map_err(|_| "无法创建文件，请改用新文件名。")?;
    out.write_all(super::library::attachments::portable(&content).as_bytes())
        .and_then(|_| out.sync_all())
        .map_err(|_| "未能完整写入，请检查工作目录。")?;
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;
    fn draft(identity: &str) -> Record {
        Record {
            id: uuid::Uuid::new_v4().simple().to_string(),
            identity: identity.into(),
            name: String::new(),
            version: String::new(),
            values: BTreeMap::from([
                ("body".into(), "**手写内容**".into()),
                ("image".into(), "data:image/png;base64,AAAA".into()),
            ]),
            target: Some("local:论文".into()),
            updated: 1,
        }
    }
    #[test]
    fn independent_drafts_survive_restart_and_clear_per_window() {
        let root = tempfile::tempdir().unwrap();
        let store = || Store {
            identity: "local".into(),
            dir: root.path().join("local"),
            automatic: true,
        };
        let mut first = draft("local");
        let second = draft("local");
        store().save(&first).unwrap();
        store().save(&second).unwrap();
        first.values.insert("body".into(), "新版草稿".into());
        store().save(&first).unwrap();
        assert_eq!(store().read(&first.id).unwrap().values, first.values);
        assert_eq!(store().read(&second.id).unwrap().values, second.values);
        assert_eq!(store().read(&first.id).unwrap().target, first.target);
        store().delete(&first.id).unwrap();
        assert!(store().read(&first.id).is_err());
        assert_eq!(store().read(&second.id).unwrap().values, second.values);
    }
    #[test]
    fn nas_only_requires_opt_in_and_preserves_account_boundary() {
        let root = tempfile::tempdir().unwrap();
        let store = Store {
            identity: "nas1".into(),
            dir: root.path().join("nas1"),
            automatic: false,
        };
        let note = draft("nas1");
        assert!(store.save(&note).is_err());
        assert!(!store.dir.exists());
        store.write(&store.dir.join("preference"), b"1").unwrap();
        store.save(&note).unwrap();
        assert!(store.save(&draft("nas2")).is_err());
        assert!(store.delete("../other/notes").is_err());
        store.write(&store.dir.join("preference"), b"0").unwrap();
        assert!(store.save(&note).is_err());
        assert_eq!(store.read(&note.id).unwrap().values, note.values);
    }
    #[test]
    fn cannot_resume_an_open_draft_twice() {
        let id = uuid::Uuid::new_v4().simple().to_string();
        reserve(&id, "draft-window-a").unwrap();
        assert!(reserve(&id, "draft-window-b").is_err());
        forget("draft-window-a");
        reserve(&id, "draft-window-b").unwrap();
        forget("draft-window-b");
    }
}
