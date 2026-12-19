//! 研究资料独立于摘录扫描。研究同步只交换规则和动态，生成页按位置重建。
//! 生成页需核对预期内容，快照只能由后端读取同一存储位置的活动笔记创建。
use super::*;

const ROOT: &str = ".magpieclip-research";

// 自定义协议 WebView 未提供 SubtleCrypto 时使用同一 SHA-256 算法。
#[tauri::command]
pub fn research_digest(window: WebviewWindow, text: String) -> Result<String, String> {
    if !window.label().starts_with("quick-clip-") {
        check(&window)?;
    }
    Ok(version(&text))
}

fn path_for(loc: &Locations, nas: bool, file: &str, write: bool) -> Result<String, String> {
    if !loc.order().contains(&nas) {
        return Err("研究资料所在位置已停用，请刷新".into());
    }
    let (dir, name) = split(file);
    let allowed = match dir {
        "" => matches!(file, "state.md" | "schema.md" | "index.md" | "log.md" | "feed.md"),
        "topics" | "concepts" | "originals" => {
            !(write && dir == "originals")
                && name.strip_suffix(".md").is_some_and(|id| {
                    (1..=100).contains(&id.len())
                        && id
                            .bytes()
                            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'_' | b'-'))
                })
        }
        _ => false,
    };
    if !allowed || !valid_path(file) {
        return Err("研究文件路径无效或不可修改".into());
    }
    Ok(join(ROOT, file))
}

pub(super) async fn load(loc: &Locations, nas: bool, path: &str) -> Result<Option<String>, String> {
    if !nas {
        // 空白的默认库可能还没有根目录，用户手工选择的磁盘失联不能当空库。
        if loc.prefs.local.is_none()
            && loc.local.is_absolute()
            && matches!(fs::symlink_metadata(&loc.local),Err(e) if e.kind()==std::io::ErrorKind::NotFound)
        {
            return Ok(None);
        }
        if local::missing(&loc.local, path)? {
            return Ok(None);
        }
    }
    match read(loc, nas, path).await {
        Ok((raw, _, _)) => Ok(Some(raw)),
        Err(e) if nas => {
            if !loc.remote()?.missing(path).await? {
                return Err(e);
            }
            // 共享目录不可访问不能当作首次初始化。
            entries(loc, true, "").await?;
            Ok(None)
        }
        Err(e) => Err(e),
    }
}

pub(super) async fn write_page(
    loc: &Locations,
    nas: bool,
    path: &str,
    before: Option<&str>,
    content: &str,
) -> Result<(), String> {
    if content.len() > MAX_BYTES {
        return Err("研究文件不能超过 4 MB".into());
    }
    if let Some(old) = before {
        let (raw, etag, _) = read(loc, nas, path).await?;
        if raw != old {
            return Err("研究资料已变化，请刷新后重试".into());
        }
        if raw == content {
            return Ok(());
        }
        if nas {
            loc.remote()?.put(path, content, Some(&etag)).await?;
        } else {
            local::put(&loc.local, path, content, Some(old))?;
        }
    } else {
        ensure(loc, nas, split(path).0).await?;
        create(loc, nas, path, content).await?;
    }
    if read(loc, nas, path).await?.0 != content {
        return Err("研究文件写入后校验失败，请刷新".into());
    }
    Ok(())
}

async fn snapshot(loc: &Locations, item: &Item, id: &str) -> Result<(), String> {
    let (nas, note) = place(loc, &item.name)?;
    if !visible(note) || !valid_name(split(note).1) {
        return Err("只能为活动摘录保存原始版本".into());
    }
    let path = path_for(loc, nas, &format!("originals/{id}.md"), false)?;
    // 使用只读校验路径。创建快照不修改 NAS 上的源文件，无需源文件支持强 ETag。
    let original = checked(loc, item, "export").await?;
    if load(loc, nas, &path).await?.is_some() {
        return Ok(());
    }
    write_page(loc, nas, &path, None, &original.raw).await
}

#[tauri::command]
pub async fn research_read(
    app: AppHandle,
    window: WebviewWindow,
    identity: String,
    nas: bool,
    file: String,
) -> Result<Option<String>, String> {
    check(&window)?;
    let loc = current(&app)?;
    if loc.identity() != identity {
        return Err("知识库已变更，请刷新".into());
    }
    let path = path_for(&loc, nas, &file, false)?;
    let result = load(&loc, nas, &path).await?;
    if current(&app)?.identity() != identity {
        return Err("知识库已变更，请刷新".into());
    }
    Ok(result)
}

#[tauri::command]
pub async fn research_write(
    app: AppHandle,
    window: WebviewWindow,
    identity: String,
    nas: bool,
    file: String,
    before: Option<String>,
    content: String,
) -> Result<(), String> {
    check(&window)?;
    let _guard = WRITES.lock().await;
    let loc = current(&app)?;
    check_writable(&loc, &identity)?;
    let path = path_for(&loc, nas, &file, true)?;
    write_page(&loc, nas, &path, before.as_deref(), &content).await?;
    // 索引、日志和 Wiki 会在刷新时重建，不能让这些派生写入再触发同步。
    if loc.prefs.sync_research
        && matches!(file.as_str(), "schema.md" | "feed.md")
        && before.as_deref() != Some(content.as_str())
    {
        crate::clip_scheduler::changed(&loc);
    }
    Ok(())
}

#[tauri::command]
pub async fn research_snapshot(
    app: AppHandle,
    window: WebviewWindow,
    identity: String,
    name: String,
    version: String,
    id: String,
) -> Result<(), String> {
    check(&window)?;
    let _guard = WRITES.lock().await;
    let loc = current(&app)?;
    check_writable(&loc, &identity)?;
    snapshot(
        &loc,
        &Item {
            name,
            version,
            raw: None,
        },
        &id,
    )
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::quick_clip::{
        dav::Dav,
        locations::{Mode, Preferences},
    };
    use std::net::{TcpListener, TcpStream};

    #[test]
    fn research_paths_are_scoped() {
        let loc = Locations {
            prefs: Preferences::default(),
            local: Default::default(),
            nas: None,
        };
        assert!(path_for(&loc, true, "schema.md", false).is_err());
        for file in [
            "old.md",
            "originals/q.md",
            "topics/CON.md",
            "topics/../schema.md",
            "concepts/.md",
            "topics/a.b.md",
            "/schema.md",
            "topics/é.md",
            "concepts/a%2fb.md",
            "concepts/a\\b.md",
            "originaLS/a.md",
            &format!("topics/{}.md", "z".repeat(101)),
        ] {
            assert!(path_for(&loc, false, file, true).is_err(), "{file}");
        }
        for file in [
            "state.md",
            "schema.md",
            "index.md",
            "log.md",
            "topics/ABC-0_.md",
            "concepts/x.md",
        ] {
            assert!(path_for(&loc, false, file, true).is_ok(), "{file}");
        }
        assert!(path_for(&loc, false, "originals/q.md", false).is_ok());
        assert!(!visible(ROOT));
    }

    #[test]
    fn research_storage_preserves_originals_and_checks_versions_on_local_and_dav() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().join("nas");
        let local = tmp.path().join("local");
        fs::create_dir(&root).unwrap();
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let remote = root.clone();
        let peer = std::thread::spawn(move || attachment_dav_tests::serve(listener, &remote));
        let loc = Locations {
            prefs: Preferences {
                mode: Mode::LocalFirst,
                ..Default::default()
            },
            local: local.clone(),
            nas: Some(Dav::mock(format!("http://{addr}/notes/").parse().unwrap())),
        };
        tauri::async_runtime::block_on(async {
            for nas in [false, true] {
                let dir = if nas { &root } else { &local };
                let file = path_for(&loc, nas, "schema.md", true).unwrap();
                assert_eq!(load(&loc, nas, &file).await.unwrap(), None);
                write_page(&loc, nas, &file, None, "v1").await.unwrap();
                write_page(&loc, nas, &file, Some("v1"), "v2")
                    .await
                    .unwrap();
                assert!(write_page(&loc, nas, &file, Some("v1"), "stale")
                    .await
                    .is_err());
                assert_eq!(load(&loc, nas, &file).await.unwrap().as_deref(), Some("v2"));
                let raw = if nas {
                    "\u{feff}NAS 原文\r\n"
                } else {
                    "本地原文\n"
                };
                fs::write(dir.join("a.md"), raw).unwrap();
                let mut item = Item {
                    name: key(nas, "a.md"),
                    version: version(raw),
                    raw: None,
                };
                snapshot(&loc, &item, "key_1").await.unwrap();
                fs::write(dir.join("a.md"), "next").unwrap();
                assert!(snapshot(&loc, &item, "other").await.is_err());
                item.version = version("next");
                snapshot(&loc, &item, "key_1").await.unwrap();
                assert_eq!(
                    fs::read_to_string(dir.join(ROOT).join("originals/key_1.md")).unwrap(),
                    raw
                );
                assert!(!dir.join(ROOT).join("originals/other.md").exists());
                item.name = key(nas, &file);
                item.version = version("v2");
                assert!(snapshot(&loc, &item, "hidden").await.is_err());
            }
        });
        drop(TcpStream::connect(addr).unwrap());
        peer.join().unwrap();
    }
}
