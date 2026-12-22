pub mod attachments;
pub mod batch;
pub mod research;
mod research_ids;
mod research_merge;
pub mod research_sync;
pub(super) mod status;
pub mod sync;
use super::local;
use super::locations::{check, current, Locations};
use futures_util::{stream, StreamExt};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use status::check_writable;
use std::fs;
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

#[tauri::command]
pub fn open_research_report(app: AppHandle, window: WebviewWindow) {
    if window.label() == "toast" { show(&app); }
}

pub fn show(app: &AppHandle) {
    open(app, true)
}

pub(super) fn background(app: &AppHandle) {
    open(app, false)
}

#[tauri::command]
pub fn resume_research(app: AppHandle, window: WebviewWindow) -> Result<(), String> {
    if !window.label().starts_with("quick-clip-") {
        super::locations::check_settings(&window)?;
    }
    if app.get_webview_window("library").is_none() {
        background(&app);
    }
    Ok(())
}

// 后台建窗期间仍要接收用户主动打开的请求，不能让隐藏窗口吞掉前台操作。
fn open(app: &AppHandle, visible: bool) {
    static OPENING: std::sync::Mutex<()> = std::sync::Mutex::new(());
    let app = app.clone();
    std::thread::spawn(move || {
        let Ok(_lock) = OPENING.lock() else { return };
        let Some(_opening) = super::drafts::opening(&app) else {
            return;
        };
        if let Some(w) = app.get_webview_window("library") {
            if visible {
                let _ = w.show();
                let _ = w.unminimize();
                let _ = w.set_focus();
            }
            let _ = w.emit("clips-changed", ());
        } else if WebviewWindowBuilder::new(&app, "library", WebviewUrl::App("library.html".into()))
            .disable_drag_drop_handler()
            .background_throttling(tauri::utils::config::BackgroundThrottlingPolicy::Disabled)
            .visible(visible)
            .focused(visible)
            .title("MagpieClip · 知识库")
            .inner_size(1120., 760.)
            .min_inner_size(780., 500.)
            .center()
            .build()
            .is_err()
        {
            crate::toast::show_toast(&app, "无法打开知识库", "err");
        }
    });
}
const TRASH: &str = ".magpieclip-trash";
const MAX_BYTES: usize = 4 * 1024 * 1024;
const RETENTION: i64 = 30 * 24 * 60 * 60 * 1000;
static WRITES: std::sync::LazyLock<futures_util::lock::Mutex<()>> =
    std::sync::LazyLock::new(Default::default);

fn component(s: &str) -> bool {
    let stem = s
        .split('.')
        .next()
        .unwrap_or("")
        .trim_end()
        .to_ascii_uppercase();
    !s.is_empty()
        && s.len() <= 255
        && !s.ends_with([' ', '.'])
        && !s.chars().any(char::is_control)
        && !s.contains(['/', '\\', ':', '*', '?', '"', '<', '>', '|'])
        && !matches!(
            stem.as_str(),
            "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$"
        )
        && !(stem.len() == 4
            && (stem.starts_with("COM") || stem.starts_with("LPT"))
            && stem.as_bytes()[3].is_ascii_digit())
}
pub(super) fn valid_path(s: &str) -> bool {
    s.len() <= 4096 && s.split('/').count() <= 64 && s.split('/').all(component)
}
pub(super) fn valid_name(s: &str) -> bool {
    component(s) && s.len() > 3 && s.to_ascii_lowercase().ends_with(".md")
}
fn join(dir: &str, name: &str) -> String {
    if name.is_empty() {
        return dir.to_owned();
    }
    if dir.is_empty() {
        name.to_owned()
    } else {
        format!("{dir}/{name}")
    }
}
fn key(nas: bool, path: &str) -> String {
    format!("{}:{path}", if nas { "nas" } else { "local" })
}
fn version(raw: &str) -> String {
    format!("{:x}", Sha256::digest(raw.as_bytes()))
}
fn visible(path: &str) -> bool {
    path.split('/')
        .all(|s| !s.starts_with('.') && !s.starts_with('@') && s != "#recycle")
}
fn place<'a>(loc: &Locations, id: &'a str) -> Result<(bool, &'a str), String> {
    let (prefix, path) = id.split_once(':').ok_or("缺少存储位置")?;
    let nas = match prefix {
        "local" => false,
        "nas" => true,
        _ => return Err("存储位置无效".into()),
    };
    if !loc.order().contains(&nas) || (!path.is_empty() && !valid_path(path)) {
        return Err("摘录路径无效或存储位置已停用".into());
    }
    Ok((nas, path))
}
pub(super) fn folder<'a>(loc: &Locations, id: &'a str) -> Result<(bool, &'a str), String> {
    let (nas, path) = place(loc, id)?;
    if !visible(path) || path.split('/').count() > 58 {
        return Err("请选择有效的分类目录".into());
    }
    Ok((nas, path))
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct TrashInfo {
    original: String,
    deleted_at: i64,
}
#[derive(Serialize, Deserialize)]
pub struct Row {
    name: String,
    raw: String,
    version: String,
    date: String,
    trash: Option<TrashInfo>,
}
#[derive(Serialize)]
pub struct Listing {
    status: serde_json::Value,
    dir: String,
    rows: Vec<Row>,
    folders: Vec<String>,
    skipped: usize,
    errors: Vec<String>,
}
#[derive(Deserialize)]
pub struct Change {
    name: String,
    version: String,
    tags: Vec<String>,
}
#[derive(Deserialize)]
pub struct Item {
    name: String,
    version: String,
    raw: Option<String>,
}

fn trash_path(path: &str, raw: &str, now: i64) -> String {
    let (parent, file) = path.rsplit_once('/').unwrap_or(("", path));
    let id = uuid::Uuid::new_v4().simple();
    join(
        &join(TRASH, parent),
        &format!(
            "{now}-{id}-{}-{file}",
            &version(&attachments::rebase(raw, &join(TRASH, path)))[..16]
        ),
    )
}
fn trash_info(nas: bool, path: &str) -> Option<(TrashInfo, &str)> {
    let rest = path.strip_prefix(TRASH)?.strip_prefix('/')?;
    let (dir, file) = rest.rsplit_once('/').unwrap_or(("", rest));
    let mut parts = file.splitn(4, '-');
    let deleted_at = parts.next()?.parse::<i64>().ok()?;
    let nonce = parts.next()?;
    let fingerprint = parts.next()?;
    let original = parts.next()?;
    if deleted_at <= 0
        || nonce.len() != 32
        || !nonce.bytes().all(|b| b.is_ascii_hexdigit())
        || fingerprint.len() != 16
        || !valid_name(original)
        || !visible(dir)
        || !visible(original)
    {
        return None;
    }
    Some((
        TrashInfo {
            original: key(nas, &join(dir, original)),
            deleted_at,
        },
        fingerprint,
    ))
}
async fn entries(loc: &Locations, nas: bool, dir: &str) -> Result<Vec<(String, bool)>, String> {
    if nas {
        loc.remote()?.entries(dir).await
    } else {
        local::entries(&loc.local, dir)
    }
}
async fn read(loc: &Locations, nas: bool, path: &str) -> Result<(String, String, String), String> {
    if nas {
        loc.remote()?.read(path).await
    } else {
        let (raw, date) = local::read(&loc.local, path)?;
        Ok((raw, String::new(), date))
    }
}
async fn remove(
    loc: &Locations,
    nas: bool,
    path: &str,
    raw: &str,
    etag: &str,
) -> Result<(), String> {
    if nas {
        loc.remote()?.delete(path, etag).await
    } else {
        local::delete(&loc.local, path, raw)
    }
}
async fn replace(
    loc: &Locations,
    nas: bool,
    path: &str,
    raw: &str,
    etag: &str,
    next: &str,
) -> Result<(), String> {
    if raw == next {
        return Ok(());
    }
    sync::archive(loc, nas, path, raw).await?;
    if nas {
        loc.remote()?.put(path, next, Some(etag)).await
    } else {
        local::put(&loc.local, path, next, Some(raw))
    }
}
async fn ensure(loc: &Locations, nas: bool, dir: &str) -> Result<(), String> {
    if !nas {
        if !loc.local.is_absolute() {
            return Err("本地目录不可用".into());
        }
        if loc.prefs.local.is_none() {
            fs::create_dir_all(&loc.local).map_err(|e| e.to_string())?;
        }
        if dir.is_empty() {
            return Ok(());
        }
        return local::mkdir(&loc.local, dir);
    }
    let mut parent = String::new();
    for part in dir.split('/').filter(|p| !p.is_empty()) {
        let path = join(&parent, part);
        if !entries(loc, nas, &parent)
            .await?
            .iter()
            .any(|(name, is_dir)| *is_dir && name == part)
        {
            loc.remote()?.mkdir(&path).await?;
        }
        parent = path;
    }
    Ok(())
}
pub(super) async fn create(
    loc: &Locations,
    nas: bool,
    path: &str,
    body: &str,
) -> Result<(), String> {
    if !valid_path(path) || !valid_name(path.rsplit('/').next().unwrap_or("")) {
        return Err("文件名过长或无效".into());
    }
    if body.len() > MAX_BYTES {
        return Err("单条摘录不能超过 4 MB".into());
    }
    if nas {
        loc.remote()?.put(path, body, None).await
    } else {
        local::put(&loc.local, path, body, None)
    }
}

#[derive(Serialize)]
pub struct Document {
    name: String,
    title: String,
    created: String,
}

fn document(name: String, raw: &str) -> Document {
    let mut lines = raw.trim_start_matches('\u{feff}').lines();
    let first = lines.next().unwrap_or("");
    let mut title = String::new();
    let mut created = String::new();
    if first == "---" {
        for line in lines.by_ref().take_while(|line| *line != "---") {
            let Some((key, value)) = line.split_once(':') else {
                continue;
            };
            let field = match key {
                "title" => &mut title,
                "created" => &mut created,
                _ => continue,
            };
            *field = serde_json::from_str::<String>(value.trim())
                .unwrap_or_else(|_| value.trim().into());
        }
    } else {
        title = first
            .trim_start_matches('#')
            .trim()
            .chars()
            .take(90)
            .collect();
    }
    if title.trim().is_empty() {
        title = split(name.split_once(':').unwrap().1).1.to_string();
    }
    Document {
        name,
        title: title.chars().take(200).collect(),
        created,
    }
}

// 快捷摘录的选择器只接收标题和定位信息，不返回正文、图片，也不刷新回收站或离线缓存。
#[tauri::command]
pub async fn clip_documents(
    app: AppHandle,
    window: WebviewWindow,
) -> Result<serde_json::Value, String> {
    let identity = {
        let sessions = super::SESSIONS.lock().unwrap();
        let session = sessions.get(window.label()).ok_or("请从摘录窗口操作")?;
        session
            .destination
            .as_ref()
            .map_err(Clone::clone)?
            .identity()
    };
    let loc = current(&app)?;
    if loc.identity() != identity {
        return Err("知识库已切换，请重新打开摘录窗口".into());
    }
    let mut docs = vec![];
    let mut out = Listing {
        status: serde_json::Value::Null,
        dir: loc.label(),
        rows: vec![],
        folders: vec![],
        skipped: 0,
        errors: vec![],
    };
    for &nas in loc.order() {
        scan_entries(&loc, nas, &mut out, Some(&mut docs)).await;
    }
    if current(&app)?.identity() != identity {
        return Err("知识库已切换，请重新打开摘录窗口".into());
    }
    Ok(serde_json::json!({"docs": docs, "partial": out.skipped > 0 || !out.errors.is_empty()}))
}

async fn scan(loc: &Locations, nas: bool, out: &mut Listing) -> bool {
    scan_entries(loc, nas, out, None).await
}

async fn scan_entries(
    loc: &Locations,
    nas: bool,
    out: &mut Listing,
    mut docs: Option<&mut Vec<Document>>,
) -> bool {
    if !nas && loc.prefs.local.is_some() && !loc.local.is_dir() {
        out.errors
            .push("所选本地文件夹不可用，请检查磁盘或重新选择文件夹".into());
        return false;
    }
    let mut pending = vec![String::new()];
    let now = chrono::Utc::now().timestamp_millis();
    while let Some(dir) = pending.pop() {
        let trash = dir.split('/').next() == Some(TRASH);
        let list = match entries(loc, nas, &dir).await {
            Ok(v) => v,
            Err(e) => {
                out.errors.push(format!("{}：{e}", key(nas, &dir)));
                if dir.is_empty() {
                    return false;
                }
                continue;
            }
        };
        let mut files = Vec::new();
        for (name, is_dir) in list {
            let path = join(&dir, &name);
            if !valid_path(&path) {
                out.skipped += 1;
                continue;
            }
            if is_dir {
                if !visible(&name) && (path != TRASH || docs.is_some()) {
                    continue;
                }
                if path.split('/').count() > if trash { 59 } else { 58 } {
                    out.skipped += 1;
                    continue;
                }
                if !trash && path != TRASH {
                    out.folders.push(key(nas, &path));
                }
                pending.push(path);
            } else if valid_name(&name)
                && visible(&name)
                && (!trash || trash_info(nas, &path).is_some())
            {
                files.push(path)
            }
        }
        let mut loaded = stream::iter(files)
            .map(|path| async move {
                let result = read(loc, nas, &path).await;
                (path, result)
            })
            .buffer_unordered(5);
        while let Some((path, result)) = loaded.next().await {
            let Ok((raw, etag, date)) = result else {
                out.skipped += 1;
                continue;
            };
            if let Some(list) = docs.as_mut() {
                list.push(document(key(nas, &path), &raw));
                continue;
            }
            let raw = if trash {
                raw
            } else {
                match attachments::migrate(loc, nas, &path, &raw, &etag).await {
                    Ok(Some(next)) => next,
                    Ok(None) => raw,
                    Err(e) => {
                        out.errors
                            .push(format!("{} 图片迁移失败：{e}", key(nas, &path)));
                        raw
                    }
                }
            };
            let hash = version(&raw);
            let info = trash_info(nas, &path);
            if let Some((ref meta, proof)) = info {
                // 只清理本应用生成、内容未变且已过期的回收文件。
                if meta.deleted_at <= now - RETENTION && hash.starts_with(proof) {
                    let _guard = WRITES.lock().await;
                    match remove(loc, nas, &path, &raw, &etag).await {
                        Ok(()) => continue,
                        Err(e) => out.errors.push(format!("过期摘录清理失败：{e}")),
                    }
                }
            }
            out.rows.push(Row {
                name: key(nas, &path),
                version: hash,
                raw,
                date,
                trash: info.map(|v| v.0),
            });
        }
    }
    true
}
#[tauri::command]
pub async fn load_library(app: AppHandle, window: WebviewWindow) -> Result<Listing, String> {
    check(&window)?;
    let loc = current(&app)?;
    let store = status::Store::new(&app, &loc)?;
    let sequence = status::begin_read();
    let mut out = Listing {
        status: serde_json::Value::Null,
        dir: loc.label(),
        rows: vec![],
        folders: vec![],
        skipped: 0,
        errors: vec![],
    };
    let mut nas_state = "disabled";
    let mut complete_roots = Vec::new();
    for &nas in loc.order() {
        out.folders.push(key(nas, ""));
        let before = (out.errors.len(), out.skipped);
        let reachable = scan(&loc, nas, &mut out).await;
        if reachable && before == (out.errors.len(), out.skipped) {
            complete_roots.push(if nas { "nas" } else { "local" });
        }
        if nas {
            let denied = out.errors[before.0..]
                .iter()
                .any(|message| message.ends_with(super::dav::ACCESS_DENIED));
            nas_state = if !loc.connected() || (!reachable && denied) {
                "login"
            } else if !reachable {
                "offline"
            } else if before != (out.errors.len(), out.skipped) {
                "partial"
            } else {
                "online"
            };
        }
    }
    if nas_state == "online" && loc.order() == [true] && loc.prefs.offline_cache {
        if let Err(e) = attachments::cache(&app, &loc, &store, &out).await {
            out.errors.push(format!("未更新离线附件：{e}"));
        }
    }
    for &nas in loc.order() {
        let dir = key(nas, "attachments");
        let prefix = format!("{dir}/");
        if !out.rows.iter().any(|r| r.name.starts_with(&prefix))
            && !out.folders.iter().any(|p| p.starts_with(&prefix))
        {
            out.folders.retain(|p| p != &dir);
        }
    }
    out.folders.sort();
    let _lock = super::locations::SETTINGS_WRITE.lock().unwrap();
    let active = current(&app)?;
    if sequence != status::read_sequence()
        || active.identity() != loc.identity()
        || active.prefs.offline_cache != loc.prefs.offline_cache
    {
        return Err("正在重新读取知识库".into());
    }
    store.finish_read(&loc, nas_state, &mut out);
    out.status["completeRoots"] = serde_json::json!(complete_roots);
    Ok(out)
}

#[tauri::command]
pub fn clear_offline_cache(
    app: AppHandle,
    window: WebviewWindow,
    identity: String,
) -> Result<(), String> {
    super::locations::check_settings(&window)?;
    super::locations::clear_cache(&app, &identity)
}
fn tagged(raw: &str, tags: &[String]) -> Result<String, String> {
    if tags.len() > 256
        || tags
            .iter()
            .any(|t| t.trim().is_empty() || t.len() > 1024 || t.chars().any(char::is_control))
    {
        return Err("标签无效".into());
    }
    let mut seen = std::collections::HashSet::new();
    let tags: Vec<_> = tags
        .iter()
        .filter(|t| seen.insert(t.to_lowercase()))
        .collect();
    let line = format!(
        "tags: {}",
        serde_json::to_string(&tags).map_err(|e| e.to_string())?
    );
    let body = raw.strip_prefix('\u{feff}').unwrap_or(raw);
    let bom = &raw[..raw.len() - body.len()];
    let nl = if body.starts_with("---\r\n")
        || body
            .lines()
            .next()
            .is_some_and(|l| body[l.len()..].starts_with("\r\n"))
    {
        "\r\n"
    } else {
        "\n"
    };
    if !body.starts_with(&format!("---{nl}")) {
        return Ok(format!("{bom}---{nl}{line}{nl}---{nl}{body}"));
    }
    let end = body
        .find(&format!("{nl}---{nl}"))
        .ok_or("属性区不完整，已保留原文")?;
    let head = &body[..end];
    let Some(start) = head.find(&format!("{nl}tags:")).map(|p| p + nl.len()) else {
        return Ok(format!("{bom}{head}{nl}{line}{}", &body[end..]));
    };
    let stop = start + head[start..].find(nl).unwrap_or(head.len() - start);
    if head[stop..].strip_prefix(nl).is_some_and(|rest| {
        rest.starts_with([' ', '\t', '-']) || rest.lines().any(|s| s.starts_with("tags:"))
    }) {
        return Err("暂不修改多行或重复标签".into());
    }
    Ok(format!("{bom}{}{line}{}", &body[..start], &body[stop..]))
}

fn split(path: &str) -> (&str, &str) {
    path.rsplit_once('/').unwrap_or(("", path))
}
fn preserve(old: &str, body: &str) -> String {
    let clean = body.trim_start_matches('\u{feff}').to_owned();
    let mut next = if !clean.contains("\r\n")
        && old
            .split_once('\n')
            .is_some_and(|(line, _)| line.ends_with('\r'))
    {
        clean.replace('\n', "\r\n")
    } else {
        clean
    };
    if old.starts_with('\u{feff}') {
        next.insert(0, '\u{feff}')
    }
    next
}

async fn change_folder(
    loc: &Locations,
    action: &str,
    items: &[Item],
    target: &str,
) -> Result<(), String> {
    let (nas, path) = folder(loc, target)?;
    let (parent, name) = split(path);
    if path.eq_ignore_ascii_case("attachments") {
        return Err("attachments 是图片和录音的存放目录".into());
    }
    if name.is_empty() {
        return Err("请输入文件夹名".into());
    }
    if action == "mkdir" && items.is_empty() {
        if parent.is_empty() {
            ensure(loc, nas, parent).await?;
        }
        if entries(loc, nas, parent)
            .await?
            .iter()
            .any(|(n, _)| n == name)
        {
            return Err("同名文件夹或文件已存在".into());
        }
        return if nas {
            loc.remote()?.mkdir(path).await
        } else {
            local::mkdir(&loc.local, path)
        };
    }
    if action == "renameFolder" && items.len() == 1 {
        let (src, old) = folder(loc, &items[0].name)?;
        if old.eq_ignore_ascii_case("attachments") {
            return Err("不能重命名附件目录".into());
        }
        if nas == src && !old.is_empty() && split(old).0 == parent {
            return if nas {
                loc.remote()?.rename_dir(old, path).await
            } else {
                local::rename_dir(&loc.local, old, path)
            };
        }
    }
    Err("只能在原位置重命名分类文件夹".into())
}

struct Note {
    nas: bool,
    path: String,
    raw: String,
    etag: String,
}
async fn checked(loc: &Locations, item: &Item, action: &str) -> Result<Note, String> {
    let (nas, path) = place(loc, &item.name)?;
    let trash = matches!(action, "restore" | "purge") || (action == "export" && !visible(path));
    if !valid_name(split(path).1)
        || (if trash {
            trash_info(nas, path).is_none()
        } else {
            !visible(path)
        })
    {
        return Err("该文件不能执行此操作".into());
    }
    let (raw, etag, _) = read(loc, nas, path).await?;
    if version(&raw) != item.version {
        return Err(format!("{} 已变化，请刷新后重试", item.name));
    }
    if nas && action != "export" {
        super::dav::strong_etag(&etag)?;
    }
    Ok(Note {
        nas,
        path: path.into(),
        raw,
        etag,
    })
}

async fn transfer(loc: &Locations, n: &Note, to: &str) -> Result<(), String> {
    let (nas, path) = place(loc, to)?;
    if nas == n.nas && path == n.path {
        return Ok(());
    }
    ensure(loc, nas, split(path).0).await?;
    if nas != n.nas {
        attachments::copy(loc, n.nas, &n.raw).await?;
    }
    let body = attachments::rebase(&n.raw, path);
    create(loc, nas, path, &body).await?;
    match read(loc, nas, path).await {
        Ok((copy, _, _)) if copy == body => (),
        _ => return Err(format!("目标 {to} 校验失败，已保留原件")),
    }
    remove(loc, n.nas, &n.path, &n.raw, &n.etag)
        .await
        .map_err(|e| format!("已写入 {to}，原件移除未确认，请刷新核对：{e}"))
}

async fn apply(
    loc: &Locations,
    action: &str,
    items: Vec<Item>,
    target: &str,
    export: Option<&std::path::Path>,
) -> Result<Vec<String>, String> {
    let _guard = WRITES.lock().await;
    if matches!(action, "mkdir" | "renameFolder") {
        change_folder(loc, action, &items, target).await?;
        // 同步只跟踪活动摘录，创建空目录不会产生新的同步内容。
        if action == "renameFolder" && items[0].name != target {
            crate::clip_scheduler::changed(loc);
        }
        return Ok(vec![target.to_owned()]);
    }
    if items.is_empty() {
        return Err("请选择摘录".into());
    }
    let mut seen = std::collections::HashSet::new();
    let mut destinations = std::collections::HashSet::new();
    let mut batch = Vec::new();
    for item in items {
        if !seen.insert(item.name.clone()) {
            return Err("重复选择了同一条摘录".into());
        }
        let n = checked(loc, &item, action).await?;
        let original = trash_info(n.nas, &n.path).map(|(m, _)| m.original);
        let file = split(
            original
                .as_deref()
                .and_then(|s| s.split_once(':'))
                .map_or(n.path.as_str(), |(_, p)| p),
        )
        .1;
        let mut next = None;
        let to = match action {
            "edit" => {
                let body = preserve(&n.raw, item.raw.as_deref().ok_or("缺少编辑内容")?);
                let body = if body.lines().any(|s| s.starts_with("images: [\"data:image/")) {
                    attachments::externalize(loc, n.nas, &n.path, &body).await?.into_owned()
                } else { body };
                if body.len() > MAX_BYTES {
                    return Err("单条摘录不能超过 4 MB".into());
                }
                next = Some(body);
                item.name
            }
            "move" => {
                let (nas, parent) = folder(loc, target)?;
                key(nas, &join(parent, file))
            }
            "trash" if n.nas => key(true, &super::media::synced_trash(
                &n.path, &n.raw, chrono::Utc::now().timestamp_millis(),
            )),
            "trash" => key(
                n.nas,
                &trash_path(&n.path, &n.raw, chrono::Utc::now().timestamp_millis()),
            ),
            "restore" => trash_info(n.nas, &n.path).ok_or("回收记录无效")?.0.original,
            "purge" => item.name,
            "export" => {
                if destinations.contains(file) {
                    format!("{}-{file}", uuid::Uuid::new_v4())
                } else {
                    file.to_owned()
                }
            }
            _ => return Err("未知操作".into()),
        };
        if !destinations.insert(to.clone()) {
            return Err("多个文件目标重名，请分开操作".into());
        }
        batch.push((n, to, next))
    }
    // 单条、批量和 AI 编辑共用此处。只统计已确认且未回滚的活动摘录变更，
    // 避免在同步本身复用的 replace / transfer 等底层操作里再次排队。
    let mut changed = 0;
    let mut done = Vec::new();
    for (n, to, next) in &batch {
        let result = match action {
            "edit" => {
                replace(
                    loc,
                    n.nas,
                    &n.path,
                    &n.raw,
                    &n.etag,
                    next.as_deref().unwrap(),
                )
                .await
            }
            "purge" => remove(loc, n.nas, &n.path, &n.raw, &n.etag).await,
            "export" => attachments::export(loc, n, export.ok_or("请选择导出位置")?, to).await,
            _ => transfer(loc, n, to).await,
        };
        if let Err(e) = result {
            let mut rolled = 0;
            if action == "edit" {
                for (old, _, content) in &batch[..done.len()] {
                    if content.as_ref() == Some(&old.raw) {
                        rolled += 1;
                    } else if !old.nas
                        && local::put(&loc.local, &old.path, &old.raw, content.as_deref()).is_ok()
                    {
                        rolled += 1;
                        changed -= 1;
                    }
                }
            }
            if changed > 0 {
                crate::clip_scheduler::changed(loc);
            }
            return Err(format!(
                "{}：{e}（已完成 {}/{}，请刷新核对）",
                n.path,
                done.len() - rolled,
                batch.len()
            ));
        }
        let modified = match action {
            "edit" => next.as_ref() != Some(&n.raw),
            "move" => key(n.nas, &n.path) != *to,
            "trash" | "restore" => true,
            _ => false,
        };
        if modified {
            changed += 1;
        }
        done.push(to.clone());
    }
    if changed > 0 {
        crate::clip_scheduler::changed(loc);
    }
    Ok(done)
}

#[tauri::command]
pub async fn manage_library(
    app: AppHandle,
    window: WebviewWindow,
    dir: String,
    identity: String,
    action: String,
    items: Vec<Item>,
    target: String,
) -> Result<Vec<String>, String> {
    check(&window)?;
    let export = if action == "export" {
        let Some(file) = rfd::AsyncFileDialog::new()
            .set_title("导出 Markdown 到文件夹")
            .pick_folder()
            .await
        else {
            return Ok(vec![]);
        };
        Some(file.path().to_owned())
    } else {
        None
    };
    let loc = current(&app)?;
    if dir != loc.label() {
        return Err("目录已变化，请刷新".into());
    }
    check_writable(&loc, &identity)?;
    apply(&loc, &action, items, &target, export.as_deref()).await
}
#[tauri::command]
pub async fn update_tags(
    app: AppHandle,
    window: WebviewWindow,
    dir: String,
    identity: String,
    changes: Vec<Change>,
) -> Result<(), String> {
    check(&window)?;
    let loc = current(&app)?;
    if dir != loc.label() {
        return Err("目录已变化，请刷新".into());
    }
    check_writable(&loc, &identity)?;
    let mut items = Vec::new();
    for c in changes {
        let mut item = Item {
            name: c.name,
            version: c.version,
            raw: None,
        };
        let n = checked(&loc, &item, "edit").await?;
        item.raw = Some(tagged(&n.raw, &c.tags)?);
        items.push(item)
    }
    apply(&loc, "edit", items, "", None).await.map(|_| ())
}

#[cfg(test)]
async fn save_in(loc: &Locations, target: &str, body: &str) -> Result<String, String> {
    save_at(loc, target, body, (false, false)).await
}
pub(super) async fn save_at(loc: &Locations, target: &str, body: &str, allow:(bool,bool)) -> Result<String, String> {
    let _guard = WRITES.lock().await;
    let (nas, path) = folder(loc, target)?;
    if path.is_empty() {
        ensure(loc, nas, path).await?;
    }
    let name = format!(
        "{}-{}.md",
        chrono::Local::now().format("%Y%m%d-%H%M%S"),
        uuid::Uuid::new_v4()
    );
    let name = if nas { super::service::filename(loc.remote()?,body).unwrap_or(name) } else { name };
    let file = join(path, &name);
    let content = attachments::externalize(loc, nas, &file, body).await?;
    if nas && loc.remote()?.is_service() {
        if content.len()>MAX_BYTES{return Err("单条摘录不能超过 4 MB".into())}
        loc.remote()?.put_clip(&file,&content,allow).await?;
    } else {
        create(loc, nas, &file, &content).await?;
    }
    Ok(format!("已保存到 {target}"))
}
#[cfg(test)]
mod attachment_dav_tests;
#[cfg(test)]
mod dav_tests;
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn migrate_images_preserve_history_rebase_and_export() {
        let tmp = tempfile::tempdir().unwrap();
        let loc = Locations {
            local: tmp.path().into(),
            prefs: Default::default(),
            nas: None,
        };
        let old="\u{feff}---\r\ntitle: \"test\"\r\nimage: \"data:image/png;base64,iVBORw0KGgo=\"\r\nmagpieDocument: {\"name\":\"local:b.md\"}\r\n---\r\n## 摘录\r\n\r\n保持  空格\r\n";
        let file = "研究/note.md";
        local::mkdir(&loc.local, "研究").unwrap();
        local::put(&loc.local, file, old, None).unwrap();
        tauri::async_runtime::block_on(async {
            let mut out = listing();
            assert!(scan(&loc, false, &mut out).await);
            assert!(out.errors.is_empty(), "{:?}", out.errors);
            let row = &out.rows[0];
            let path = *attachments::links(&row.raw).first().unwrap();
            let bytes = b"\x89PNG\r\n\x1a\n";
            assert_eq!(local::read_bytes(&loc.local, path).unwrap(), bytes);
            let expected = old.replace("image: \"data:image/png;base64,iVBORw0KGgo=\"\r\n", "");
            assert_eq!(
                row.raw,
                format!("{expected}\r\n![MagpieClip](../{path})\r\n")
            );
            assert_eq!(row.version, version(&row.raw));
            let mut again = listing();
            scan(&loc, false, &mut again).await;
            assert_eq!(again.rows[0].raw, row.raw);
            let history = loc.local.join(".magpieclip-history").join(version(file));
            let snapshots = fs::read_dir(history).unwrap().collect::<Vec<_>>();
            assert_eq!(snapshots.len(), 1);
            assert_eq!(
                fs::read_to_string(snapshots[0].as_ref().unwrap().path()).unwrap(),
                old
            );

            let moved = apply(
                &loc,
                "move",
                vec![item(&row.name, &row.raw)],
                "local:",
                None,
            )
            .await
            .unwrap()
            .remove(0);
            let root = local::read(&loc.local, "note.md").unwrap().0;
            assert_eq!(root, row.raw.replace("../attachments/", "attachments/"));
            let trash = apply(&loc, "trash", vec![item(&moved, &root)], "", None)
                .await
                .unwrap()
                .remove(0);
            let trashed = local::read(&loc.local, &trash[6..]).unwrap().0;
            assert_eq!(trashed, row.raw);
            assert!(version(&trashed).starts_with(trash_info(false, &trash[6..]).unwrap().1));
            let dest = tempfile::tempdir().unwrap();
            apply(
                &loc,
                "export",
                vec![item(&trash, &trashed)],
                "",
                Some(dest.path()),
            )
            .await
            .unwrap();
            assert_eq!(local::read_bytes(dest.path(), path).unwrap(), bytes);
            assert_eq!(local::read(dest.path(), "note.md").unwrap().0, root);
            apply(&loc, "restore", vec![item(&trash, &trashed)], "", None)
                .await
                .unwrap();
            assert_eq!(local::read(&loc.local, "note.md").unwrap().0, root);

            let multi = old.replace(
                "image: \"data:image/png;base64,iVBORw0KGgo=\"",
                "images: [\"data:image/png;base64,iVBORw0KGgo=\",\"data:image/jpeg;base64,/9j/\"]",
            );
            loc.save(&multi).await.unwrap();
            save_in(&loc, "local:研究", &multi).await.unwrap();
            let mut out = listing();
            scan(&loc, false, &mut out).await;
            assert_eq!(
                out.rows
                    .iter()
                    .filter(|r| attachments::links(&r.raw).len() == 2)
                    .count(),
                2
            );
            assert_eq!(
                fs::read_dir(loc.local.join("attachments")).unwrap().count(),
                2
            );
        });
    }

    #[test]
    fn migration_never_replaces_bad_attachment_or_concurrent_edit() {
        let tmp = tempfile::tempdir().unwrap();
        let loc = Locations {
            local: tmp.path().into(),
            prefs: Default::default(),
            nas: None,
        };
        let raw = "---\nimage: \"data:image/jpeg;base64,/9j/\"\n---\n## 摘录\n";
        let file = "note.md";
        let path = format!("attachments/{:x}.jpg", Sha256::digest(b"\xff\xd8\xff"));
        local::put(&loc.local, file, raw, None).unwrap();
        local::mkdir(&loc.local, "attachments").unwrap();
        local::create_bytes(&loc.local, &path, b"collision").unwrap();
        tauri::async_runtime::block_on(async {
            let mut out = listing();
            scan(&loc, false, &mut out).await;
            assert_eq!(out.errors.len(), 1);
            assert_eq!(out.rows[0].raw, raw);
            assert_eq!(local::read(&loc.local, file).unwrap().0, raw);
            assert_eq!(local::read_bytes(&loc.local, &path).unwrap(), b"collision");
            fs::remove_file(loc.local.join(path)).unwrap();
            local::put(&loc.local, file, "new", Some(raw)).unwrap();
            assert!(attachments::migrate(&loc, false, file, raw, "")
                .await
                .is_err());
            assert_eq!(local::read(&loc.local, file).unwrap().0, "new");
        });
    }
    #[test]
    fn keep_markdown() {
        let raw = "\u{feff}---\r\ntags: []\r\n---\r\n正文\r\ntags: unchanged";
        assert_eq!(
            tagged(raw, &["AI".into(), "ai".into()]).unwrap(),
            raw.replacen("[]", r#"["AI"]"#, 1)
        );
        assert!(tagged("---\ntags:\n - a\n---\ntext", &[]).is_err());
        assert!(!valid_name("../a.md"));
    }

    fn item(name: &str, raw: &str) -> Item {
        Item {
            name: name.into(),
            version: version(raw),
            raw: None,
        }
    }
    fn listing() -> Listing {
        Listing {
            status: serde_json::Value::Null,
            dir: String::new(),
            rows: vec![],
            folders: vec![],
            skipped: 0,
            errors: vec![],
        }
    }
    #[test]
    fn picker_lists_nested_notes_without_exposing_body_or_trash() {
        let tmp = tempfile::tempdir().unwrap();
        let loc = Locations {
            local: tmp.path().to_owned(),
            prefs: Default::default(),
            nas: None,
        };
        tauri::async_runtime::block_on(async {
            ensure(&loc, false, "论文").await.unwrap();
            create(
                &loc,
                false,
                "论文/a.md",
                "---\r\ntitle: \"标题\"\r\ncreated: \"today\"\r\n---\r\nprivate",
            )
            .await
            .unwrap();
            ensure(&loc, false, TRASH).await.unwrap();
            let old = trash_path("gone.md", "expired", 1);
            create(&loc, false, &old, "expired").await.unwrap();
            let mut docs = vec![];
            let mut out = listing();
            assert!(scan_entries(&loc, false, &mut out, Some(&mut docs)).await);
            assert_eq!(docs.len(), 1);
            assert_eq!(docs[0].title, "标题");
            assert_eq!(docs[0].name, "local:论文/a.md");
            assert_eq!(docs[0].created, "today");
            assert!(out.rows.is_empty());
            assert!(loc.local.join(old).exists());
        });
    }

    #[test]
    fn disconnected_local_folder_is_not_an_empty_library() {
        let tmp = tempfile::tempdir().unwrap();
        let local = tmp.path().join("unmounted");
        let mut loc = Locations {
            local: local.clone(),
            prefs: Default::default(),
            nas: None,
        };
        loc.prefs.local = Some(local.clone());
        let mut out = listing();
        assert!(!tauri::async_runtime::block_on(scan(&loc, false, &mut out)));
        assert!(!out.errors.is_empty() && !local.exists());
    }
    #[test]
    fn nested_edit_move_trash_restore_and_export() {
        let tmp = tempfile::tempdir().unwrap();
        let loc = Locations {
            local: tmp.path().to_owned(),
            prefs: Default::default(),
            nas: None,
        };
        tauri::async_runtime::block_on(async {
            for dir in ["local:研究", "local:研究/草稿"] {
                apply(&loc, "mkdir", vec![], dir, None).await.unwrap();
            }
            apply(
                &loc,
                "renameFolder",
                vec![item("local:研究/草稿", "")],
                "local:研究/论文",
                None,
            )
            .await
            .unwrap();
            let raw = "\u{feff}标题\r\n正文";
            save_in(&loc, "local:研究/论文", raw).await.unwrap();
            let mut out = listing();
            scan(&loc, false, &mut out).await;
            assert_eq!(out.rows.len(), 1);
            assert_eq!(out.rows[0].raw, raw);
            assert!(out.folders.contains(&"local:研究/论文".into()));
            let id = &out.rows[0].name;
            let edit = Item {
                raw: Some("新标题\n正文".into()),
                ..item(id, raw)
            };
            apply(&loc, "edit", vec![edit], "", None).await.unwrap();
            assert!(apply(&loc, "trash", vec![item(id, raw)], "", None)
                .await
                .is_err());
            let new = "\u{feff}新标题\r\n正文";
            let moved = apply(&loc, "move", vec![item(id, new)], "local:研究", None)
                .await
                .unwrap()
                .remove(0);
            assert!(apply(&loc, "purge", vec![item(&moved, new)], "", None)
                .await
                .is_err());
            let trash = apply(&loc, "trash", vec![item(&moved, new)], "", None)
                .await
                .unwrap()
                .remove(0);
            let export = tempfile::tempdir().unwrap();
            let files = apply(
                &loc,
                "export",
                vec![item(&trash, new)],
                "",
                Some(export.path()),
            )
            .await
            .unwrap();
            assert_eq!(
                fs::read_to_string(export.path().join(&files[0])).unwrap(),
                new
            );
            let dest = loc.local.join(&moved[6..]);
            fs::write(&dest, "another").unwrap();
            assert!(apply(&loc, "restore", vec![item(&trash, new)], "", None)
                .await
                .is_err());
            assert_eq!(fs::read_to_string(&dest).unwrap(), "another");
            fs::remove_file(&dest).unwrap();
            apply(&loc, "restore", vec![item(&trash, new)], "", None)
                .await
                .unwrap();
            assert_eq!(fs::read_to_string(dest).unwrap(), new);
        });
    }
    #[test]
    fn cleanup_only_expired_unchanged_trash() {
        let tmp = tempfile::tempdir().unwrap();
        let loc = Locations {
            local: tmp.path().to_owned(),
            prefs: Default::default(),
            nas: None,
        };
        tauri::async_runtime::block_on(async {
            ensure(&loc, false, TRASH).await.unwrap();
            for (name, raw) in [("old.md", "same"), ("changed.md", "changed")] {
                let path = trash_path(
                    name,
                    "same",
                    chrono::Utc::now().timestamp_millis() - RETENTION - 1,
                );
                create(&loc, false, &path, raw).await.unwrap();
            }
            let mut out = listing();
            scan(&loc, false, &mut out).await;
            assert_eq!(out.rows.len(), 1);
            assert_eq!(
                out.rows[0].trash.as_ref().unwrap().original,
                "local:changed.md"
            );
            apply(
                &loc,
                "purge",
                vec![item(&out.rows[0].name, "changed")],
                "",
                None,
            )
            .await
            .unwrap();
            assert!(entries(&loc, false, TRASH).await.unwrap().is_empty());
        });
    }
}
