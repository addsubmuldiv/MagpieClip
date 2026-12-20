//! 只解析摘录末尾的托管图片和录音，存储层不接受任意 URL 或相对路径。
use super::*;
use base64::{engine::general_purpose::STANDARD, Engine};
use std::{borrow::Cow, collections::BTreeSet, path::Path};

const DIR: &str = "attachments";
use crate::quick_clip::media::{self, reference, PHOTO, RECORDING};
pub(super) fn links(raw: &str) -> BTreeSet<&str> {
    raw.lines()
        .rev()
        .skip_while(|l| l.trim().is_empty())
        .map_while(reference)
        .collect()
}
fn link(note: &str, path: &str) -> String {
    let prefix = if media::is_audio(path) {
        RECORDING
    } else {
        PHOTO
    };
    format!("{prefix}{}{path})", "../".repeat(note.matches('/').count()))
}
pub(super) fn rebase(raw: &str, note: &str) -> String {
    if !raw.contains(PHOTO) && !raw.contains(RECORDING) {
        return raw.to_owned();
    }
    let mut offset = raw.len();
    let mut seen = false;
    for line in raw.split_inclusive('\n').rev() {
        if reference(line.trim_end_matches(['\r', '\n'])).is_some() {
            seen = true;
        } else if seen || !line.trim().is_empty() {
            break;
        }
        offset -= line.len();
    }
    let mut next = raw[..offset].to_owned();
    for line in raw[offset..].split_inclusive('\n') {
        let text = line.trim_end_matches(['\r', '\n']);
        if let Some(path) = reference(text) {
            next.push_str(&link(note, path));
            next.push_str(&line[text.len()..]);
        } else {
            next.push_str(line)
        }
    }
    next
}
fn verify(path: &str, data: Vec<u8>) -> Result<Vec<u8>, String> {
    let digest = format!("{:x}", Sha256::digest(&data));
    if data.is_empty() || !local::valid_attachment(path) || !split(path).1.starts_with(&digest) {
        return Err("附件内容与文件名不符，未覆盖已有文件".into());
    }
    Ok(data)
}
async fn get(loc: &Locations, nas: bool, path: &str) -> Result<Vec<u8>, String> {
    verify(
        path,
        if nas {
            loc.remote()?.read_bytes(path).await?
        } else {
            local::read_bytes(&loc.local, path)?
        },
    )
}
fn local_store(root: &Path, path: &str, bytes: &[u8]) -> Result<(), String> {
    local::mkdir(root, DIR)?;
    if local::missing(root, path)? {
        if let Err(e) = local::create_bytes(root, path, bytes) {
            if local::missing(root, path)? {
                return Err(e);
            }
        }
    }
    verify(path, local::read_bytes(root, path)?)?;
    Ok(())
}
async fn store(loc: &Locations, nas: bool, path: &str, bytes: &[u8]) -> Result<(), String> {
    if !nas {
        ensure(loc, false, "").await?;
        return local_store(&loc.local, path, bytes);
    }
    let dav = loc.remote()?;
    if !dav.attachment_exists(path).await? {
        ensure(loc, true, DIR).await?;
        if let Err(e) = dav.create_bytes(path, bytes).await {
            if get(loc, true, path).await.is_err() {
                return Err(e);
            }
            return Ok(());
        }
    }
    get(loc, true, path).await?;
    Ok(())
}

// 仅移除旧图片字段，保留 BOM、原换行、未知属性和正文。
pub(in crate::quick_clip) async fn externalize<'a>(
    loc: &Locations,
    nas: bool,
    note: &str,
    raw: &'a str,
) -> Result<Cow<'a, str>, String> {
    let text = raw.trim_start_matches('\u{feff}');
    let mut lines = text.split_inclusive('\n');
    let first = lines.next().unwrap_or("");
    if !matches!(first, "---\n" | "---\r\n") {
        return Ok(Cow::Borrowed(raw));
    }
    let nl = &first[3..];
    let mut field = None;
    let mut closed = false;
    for line in lines {
        let s = line.trim_end_matches(['\r', '\n']);
        if s == "---" {
            closed = true;
            break;
        }
        if s.starts_with("image: \"data:image/") || s.starts_with("images: [\"data:image/") {
            if field.is_some() {
                return Err("多个图片字段，已保留原文".into());
            }
            field = Some((line, s));
        }
    }
    let Some((line, s)) = field else {
        return Ok(Cow::Borrowed(raw));
    };
    if !closed {
        return Err("图片摘录头部不完整".into());
    }
    let invalid = "图片数据无效或过大，未改写摘录";
    let values: Vec<&str> = if let Some(value) = s.strip_prefix("image: ") {
        vec![serde_json::from_str(value).map_err(|_| invalid)?]
    } else {
        serde_json::from_str(&s[8..]).map_err(|_| invalid)?
    };
    if values.is_empty() || values.len() > 8 {
        return Err(invalid.into());
    }
    let mut next = raw.replacen(line, "", 1);
    if !next.ends_with('\n') {
        next.push_str(nl)
    }
    // 迁移旧图时保留尾部录音与图片的连续性，避免录音链接被误当作正文。
    if links(&next).is_empty() {
        next.push_str(nl);
    } else {
        next.truncate(next.trim_end_matches(['\r', '\n']).len());
        next.push_str(nl);
    }
    for value in values {
        let (kind, b64) = value.split_once(',').ok_or(invalid)?;
        if b64.len() > 4 * 1024 * 1024 {
            return Err(invalid.into());
        }
        let bytes = STANDARD.decode(b64).map_err(|_| invalid)?;
        let ext = match kind {
            "data:image/png;base64" if bytes.starts_with(b"\x89PNG\r\n\x1a\n") => "png",
            "data:image/jpeg;base64" if bytes.starts_with(b"\xff\xd8\xff") => "jpg",
            _ => return Err(invalid.into()),
        };
        let path = format!("attachments/{:x}.{ext}", Sha256::digest(&bytes));
        store(loc, nas, &path, &bytes).await?;
        next.push_str(&link(note, &path));
        next.push_str(nl);
    }
    if next.len() > MAX_BYTES {
        return Err("摘录文字过长".into());
    }
    Ok(Cow::Owned(next))
}
pub(super) async fn migrate(
    loc: &Locations,
    nas: bool,
    path: &str,
    raw: &str,
    etag: &str,
) -> Result<Option<String>, String> {
    if !raw.contains("data:image/") || !raw.lines().any(|s| s.trim_end() == "## 摘录") {
        return Ok(None);
    }
    let _sync = sync::SYNC.lock().await;
    let _guard = WRITES.lock().await;
    let Cow::Owned(next) = externalize(loc, nas, path, raw).await? else {
        return Ok(None);
    };
    replace(loc, nas, path, raw, etag, &next).await?;
    if read(loc, nas, path).await?.0 != next {
        return Err("迁移后笔记校验失败，旧版已存入历史记录".into());
    }
    crate::clip_scheduler::changed(loc);
    Ok(Some(next))
}
pub(super) async fn copy(loc: &Locations, source: bool, raw: &str) -> Result<(), String> {
    for path in links(raw) {
        if get(loc, !source, path).await.is_ok() {
            continue;
        }
        let bytes = get(loc, source, path).await?;
        store(loc, !source, path, &bytes).await?;
    }
    Ok(())
}
pub(super) async fn reconcile(loc: &Locations, raw: &str) -> Result<bool, String> {
    let mut changed = false;
    for path in links(raw) {
        let here = !local::missing(&loc.local, path)?;
        let there = loc.remote()?.attachment_exists(path).await?;
        if !here || !there {
            let bytes = get(loc, !here, path).await?;
            store(loc, here, path, &bytes).await?;
            changed = true;
        }
    }
    Ok(changed)
}
pub(super) async fn export(loc: &Locations, n: &Note, root: &Path, to: &str) -> Result<(), String> {
    for path in links(&n.raw) {
        local_store(root, path, &get(loc, n.nas, path).await?)?;
    }
    local::put(root, to, &rebase(&n.raw, to), None)
}

pub(super) async fn cache(
    app: &AppHandle,
    loc: &Locations,
    store: &status::Store,
    out: &Listing,
) -> Result<(), String> {
    let root = store.media();
    let paths = out
        .rows
        .iter()
        .filter(|r| r.trash.is_none())
        .flat_map(|r| links(&r.raw))
        .collect::<BTreeSet<_>>();
    for path in paths {
        if local::read_bytes(&root, path)
            .and_then(|b| verify(path, b))
            .is_ok()
        {
            continue;
        }
        let bytes = get(loc, true, path).await?;
        let _lock = crate::quick_clip::locations::SETTINGS_WRITE.lock().unwrap();
        let active = current(app)?;
        if active.identity() != loc.identity() || !active.prefs.offline_cache {
            return Err("离线设置已变更".into());
        }
        fs::create_dir_all(&root).map_err(|e| e.to_string())?;
        local_store(&root, path, &bytes)?;
    }
    Ok(())
}

#[tauri::command]
pub async fn library_attachment(
    app: AppHandle,
    window: WebviewWindow,
    name: String,
    file: String,
) -> Result<String, String> {
    if media::is_audio(&file) {
        return Err("请选择图片".into());
    }
    let bytes = read_media(app, window, name, &file).await?;
    let mime = if file.ends_with(".jpg") {
        "jpeg"
    } else {
        "png"
    };
    Ok(format!(
        "data:image/{mime};base64,{}",
        STANDARD.encode(bytes)
    ))
}

// 音频可能比图片大得多。通过二进制 IPC 按需读取，不进缩略图缓存。
#[tauri::command]
pub async fn library_audio(
    app: AppHandle,
    window: WebviewWindow,
    name: String,
    file: String,
) -> Result<tauri::ipc::Response, String> {
    if !media::is_audio(&file) {
        return Err("请选择录音".into());
    }
    read_media(app, window, name, &file)
        .await
        .map(tauri::ipc::Response::new)
}

async fn read_media(
    app: AppHandle,
    window: WebviewWindow,
    name: String,
    file: &str,
) -> Result<Vec<u8>, String> {
    check(&window)?;
    let loc = current(&app)?;
    let (nas, note) = place(&loc, &name)?;
    let path = join(DIR, file);
    if !valid_name(split(note).1) || !local::valid_attachment(&path) {
        return Err("附件路径无效".into());
    }
    let bytes = if nas && loc.prefs.offline_cache && loc.order() == [true] {
        let root = status::Store::new(&app, &loc)?.media();
        match local::read_bytes(&root, &path).and_then(|b| verify(&path, b)) {
            Ok(b) => b,
            Err(_) => get(&loc, true, &path).await?,
        }
    } else {
        get(&loc, nas, &path).await?
    };
    Ok(bytes)
}
