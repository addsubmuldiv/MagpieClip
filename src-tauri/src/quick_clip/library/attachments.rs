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
    let mut audio = None;
    let mut closed = false;
    for line in lines {
        let s = line.trim_end_matches(['\r', '\n']);
        if s == "---" {
            closed = true;
            break;
        }
        if let Some(values) = s.strip_prefix("magpieAudio: [\"data:audio/wav;base64,") {
            if audio.is_some() || values.is_empty() {
                return Err("录音数据不完整".into());
            }
            audio = Some((line, &s["magpieAudio: ".len()..]));
        }
        if s.starts_with("image: \"data:image/") || s.starts_with("images: [\"data:image/") {
            if field.is_some() {
                return Err("多个图片字段，已保留原文".into());
            }
            field = Some((line, s));
        }
    }
    if field.is_none() && audio.is_none() {
        return Ok(Cow::Borrowed(raw));
    };
    if !closed {
        return Err("图片摘录头部不完整".into());
    }
    let invalid = "图片数据无效或过大，未改写摘录";
    let (line, s) = field.unwrap_or(("", ""));
    let values: Vec<&str> = if field.is_none() {
        vec![]
    } else if let Some(value) = s.strip_prefix("image: ") {
        vec![serde_json::from_str(value).map_err(|_| invalid)?]
    } else {
        serde_json::from_str(&s[8..]).map_err(|_| invalid)?
    };
    if (field.is_some() && values.is_empty()) || values.len() > 8 {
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
    if let Some((line, json)) = audio {
        let error = "录音不完整或过大，请分段保存";
        let items: Vec<&str> = serde_json::from_str(json).map_err(|_| error)?;
        if items.is_empty() || items.len() > 8 || json.len() > 17 * 1024 * 1024 {
            return Err(error.into());
        }
        next = next.replacen(line, "", 1);
        for item in items {
            let bytes = crate::quick_clip::voice::decode(item)?;
            let path = format!("attachments/{:x}.wav", Sha256::digest(&bytes));
            store(loc, nas, &path, &bytes).await?;
            next.push_str(&link(note, &path));
            next.push_str(nl);
        }
    }
    if !values.is_empty()
        && values.len() + links(&next).iter().filter(|p| !media::is_audio(p)).count() > 8
    {
        return Err("每条最多 8 张图片".into());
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
// 导出副本用标准 Markdown 引用定义。库内仍保留完整的末尾附件清单，避免旧客户端漏同步。
pub(in crate::quick_clip) fn portable(raw: &str) -> Cow<'_, str> {
    if !raw.contains("![图片") {
        return Cow::Borrowed(raw);
    }
    let mut tail = raw.len();
    for line in raw.split_inclusive('\n').rev() {
        if !line.trim().is_empty() && reference(line.trim_end_matches(['\r', '\n'])).is_none() {
            break;
        }
        tail -= line.len();
    }
    let (body, links) = raw.split_at(tail);
    let mut out = body.to_string();
    let mut defs = String::new();
    let mut i = 0;
    let nl = if raw.contains("\r\n") { "\r\n" } else { "\n" };
    for line in links.split_inclusive('\n') {
        if let Some(url) = line
            .trim_end()
            .strip_prefix(PHOTO)
            .and_then(|s| s.strip_suffix(')'))
        {
            i += 1;
            let label = format!("[图片{i}]");
            if body.contains(&format!("!{label}")) && !body.contains(&format!("{label}:")) {
                defs.push_str(&format!("{label}: {url}{nl}"));
                continue;
            }
        }
        out.push_str(line);
    }
    if defs.is_empty() {
        return Cow::Borrowed(raw);
    }
    out.push_str(nl);
    out.push_str(&defs);
    Cow::Owned(out)
}

pub(super) async fn export(loc: &Locations, n: &Note, root: &Path, to: &str) -> Result<(), String> {
    for path in links(&n.raw) {
        local_store(root, path, &get(loc, n.nas, path).await?)?;
    }
    local::put(root, to, &portable(&rebase(&n.raw, to)), None)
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

#[cfg(test)]
mod capture_tests {
    use super::*;
    #[test]
    fn desktop_recording_and_inline_image_survive_edit_move_and_export() {
        let dir = tempfile::tempdir().unwrap();
        let loc = Locations {
            local: dir.path().into(),
            prefs: Default::default(),
            nas: None,
        };
        let wav = b"RIFF\x26\0\0\0WAVEfmt \x10\0\0\0\x01\0\x01\0\x80\x3e\0\0\0\x7d\0\0\x02\0\x10\0data\x02\0\0\0\xff\x04";
        let raw = format!("---\nmagpieAudio: [\"data:audio/wav;base64,{}\"]\nimage: \"data:image/png;base64,iVBORw0KGgo=\"\n---\n\n## 摘录\n\n介绍\n\n![图片1]\n\n结论\n", STANDARD.encode(wav));
        tauri::async_runtime::block_on(async {
            let stored = externalize(&loc, false, "one.md", &raw).await.unwrap();
            assert!(!stored.contains("base64"));
            assert_eq!(links(&stored).len(), 2);
            let audio = links(&stored)
                .into_iter()
                .find(|s| s.ends_with(".wav"))
                .unwrap();
            assert_eq!(fs::read(dir.path().join(audio)).unwrap(), wav);
            let edited = stored.replacen(
                "---\n",
                "---\nimages: [\"data:image/jpeg;base64,/9j/\"]\n",
                1,
            );
            let updated = externalize(&loc, false, "one.md", &edited).await.unwrap();
            let moved = rebase(&updated, "folder/note.md");
            assert_eq!(links(&moved).len(), 3);
            let export = portable(&moved);
            assert!(export.contains("![图片1]\n\n结论"));
            assert!(export.contains("[图片1]: ../attachments/"));
            assert!(export.contains("[原始录音](../attachments/"));
            assert_eq!(export.matches(PHOTO).count(), 1);
            assert_eq!(
                portable(&stored.replace("![图片1]", "")).as_ref(),
                stored.replace("![图片1]", "")
            );
            assert!(externalize(
                &loc,
                false,
                "one.md",
                &raw.replace(&STANDARD.encode(wav), "AAAA")
            )
            .await
            .is_err());
        });
    }
}
