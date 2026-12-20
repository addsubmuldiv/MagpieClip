//! 按相对路径做三方比较。上一次一致的内容摘要只存在本机，按 NAS 地址和账号隔离。
//! 缺失不是删除授权：网络目录可能只列出了部分项目，绝不能据此静默删除另一侧。
use super::*;
use futures_util::lock::Mutex;
use std::collections::{BTreeMap, BTreeSet};
use std::sync::LazyLock;

pub(in crate::quick_clip) static SYNC: LazyLock<Mutex<()>> = LazyLock::new(Default::default);
const HISTORY: &str = ".magpieclip-history";
const STATE: &str = ".magpieclip-sync";

pub(super) fn location(
    app: &AppHandle,
    window: &WebviewWindow,
    dir: &str,
    identity: &str,
) -> Result<Locations, String> {
    check(window)?;
    let loc = current(app)?;
    if loc.label() != dir {
        return Err("目录已变化，请刷新".into());
    }
    check_writable(&loc, identity)?;
    Ok(loc)
}

#[derive(Serialize)]
pub struct Revision {
    id: String,
    time: i64,
    raw: String,
}

fn history_dir(path: &str) -> String {
    join(HISTORY, &version(path))
}
fn validate(path: &str) -> Result<(), String> {
    if !valid_path(path) || !visible(path) || !valid_name(split(path).1) {
        return Err("请选择有效的摘录".into());
    }
    Ok(())
}

pub(super) async fn archive(
    loc: &Locations,
    nas: bool,
    path: &str,
    raw: &str,
) -> Result<(), String> {
    validate(path)?;
    let dir = history_dir(path);
    ensure(loc, nas, &dir).await?;
    let id = format!(
        "{}-{}-{}.md",
        chrono::Utc::now().timestamp_millis(),
        uuid::Uuid::new_v4().simple(),
        version(raw)
    );
    let file = join(&dir, &id);
    create(loc, nas, &file, raw).await?;
    if nas && read(loc, nas, &file).await?.0 != raw {
        return Err("未能确认历史版本已保存，已取消修改".into());
    }
    Ok(())
}

fn revision_time(id: &str) -> Option<i64> {
    let (time, rest) = id.strip_suffix(".md")?.split_once('-')?;
    let (nonce, hash) = rest.split_once('-')?;
    if nonce.len() != 32
        || hash.len() != 64
        || !nonce
            .bytes()
            .chain(hash.bytes())
            .all(|c| c.is_ascii_hexdigit())
    {
        return None;
    }
    time.parse::<i64>().ok().filter(|v| *v > 0)
}
async fn revision(loc: &Locations, nas: bool, path: &str, id: &str) -> Result<Revision, String> {
    let time = revision_time(id).ok_or("历史版本无效")?;
    let raw = read(loc, nas, &join(&history_dir(path), id)).await?.0;
    if !id.ends_with(&format!("-{}.md", version(&raw))) {
        return Err("历史版本已被修改".into());
    }
    Ok(Revision {
        id: id.into(),
        time,
        raw,
    })
}

async fn history(loc: &Locations, name: &str) -> Result<Vec<Revision>, String> {
    let (nas, path) = place(loc, name)?;
    validate(path)?;
    let mut dir = String::new();
    for part in [HISTORY, &version(path)] {
        if !entries(loc, nas, &dir)
            .await?
            .iter()
            .any(|(n, d)| *d && n == part)
        {
            return Ok(vec![]);
        }
        dir = join(&dir, part);
    }
    let mut files = entries(loc, nas, &dir).await?;
    files.sort_unstable_by(|a, b| b.cmp(a));
    let mut result = Vec::new();
    for (id, _) in files
        .into_iter()
        .filter(|(id, d)| !*d && revision_time(id).is_some())
        .take(20)
    {
        result.push(revision(loc, nas, path, &id).await?);
    }
    Ok(result)
}
#[tauri::command]
pub async fn library_history(
    app: AppHandle,
    window: WebviewWindow,
    dir: String,
    identity: String,
    name: String,
) -> Result<Vec<Revision>, String> {
    history(&location(&app, &window, &dir, &identity)?, &name).await
}

async fn restore(loc: &Locations, item: &Item, id: &str) -> Result<(), String> {
    let _guard = WRITES.lock().await;
    let note = checked(loc, item, "edit").await?;
    let previous = revision(loc, note.nas, &note.path, id).await?;
    let body = attachments::externalize(loc, note.nas, &note.path, &previous.raw).await?;
    replace(loc, note.nas, &note.path, &note.raw, &note.etag, &body).await?;
    if note.raw != body {
        crate::clip_scheduler::changed(loc);
    }
    Ok(())
}
#[tauri::command]
pub async fn restore_version(
    app: AppHandle,
    window: WebviewWindow,
    dir: String,
    identity: String,
    item: Item,
    id: String,
) -> Result<(), String> {
    restore(&location(&app, &window, &dir, &identity)?, &item, &id).await
}

#[derive(Default, Serialize, Deserialize, Clone)]
pub struct Report {
    #[serde(skip)]
    pub(super) changed: bool,
    #[serde(default)]
    pub research_synced: bool,
    #[serde(default)]
    pub research_conflicts: Vec<String>,
    pub uploaded: usize,
    pub downloaded: usize,
    pub conflicts: Vec<String>,
    pub skipped: Vec<String>,
}

pub(super) struct Baseline {
    file: String,
    before: Option<String>,
    pub(super) hashes: BTreeMap<String, String>,
}
impl Baseline {
    pub(super) async fn load(loc: &Locations) -> Result<Self, String> {
        if loc.order().len() != 2 {
            return Err("请同时启用本地和 NAS".into());
        }
        loc.remote()?;
        ensure(loc, false, "").await?;
        if !loc.local.is_absolute() || !loc.local.is_dir() {
            return Err("本地目录不可用，请先选择文件夹".into());
        }
        local::mkdir(&loc.local, STATE)?;
        let key = version(&loc.prefs.sync_key());
        let file = join(STATE, &format!("{key}.md"));
        let before = if local::missing(&loc.local, &file)? {
            None
        } else {
            Some(local::read(&loc.local, &file)?.0)
        };
        let hashes = serde_json::from_str(before.as_deref().unwrap_or("{}"))
            .map_err(|_| "同步记录损坏，已暂停同步")?;
        Ok(Self {
            file,
            before,
            hashes,
        })
    }
    fn save(self, loc: &Locations) -> Result<(), String> {
        let data = serde_json::to_string(&self.hashes).map_err(|e| e.to_string())?;
        if self.before.as_deref() == Some(&data) {
            return Ok(());
        }
        local::put(&loc.local, &self.file, &data, self.before.as_deref())
    }
}

async fn files(loc: &Locations, nas: bool) -> Result<BTreeSet<String>, String> {
    let mut pending = vec![String::new()];
    let mut paths = BTreeSet::new();
    while let Some(dir) = pending.pop() {
        for (name, folder) in entries(loc, nas, &dir).await? {
            let path = join(&dir, &name);
            if !visible(&name) {
                continue;
            }
            if !valid_path(&path) || (folder && path.split('/').count() > 58) {
                return Err("目录过深或文件名过长，请调整后再同步".into());
            }
            if folder {
                pending.push(path);
            } else if valid_name(&name) {
                paths.insert(path);
            }
        }
    }
    Ok(paths)
}

use crate::quick_clip::nas_wire::{plan, Plan};

async fn fetch(
    loc: &Locations,
    nas: bool,
    path: &str,
    exists: bool,
) -> Result<Option<Note>, String> {
    if !exists {
        return Ok(None);
    }
    let (raw, etag, _) = read(loc, nas, path).await?;
    Ok(Some(Note {
        nas,
        path: path.into(),
        raw,
        etag,
    }))
}

async fn copy(loc: &Locations, source: &Note, dest: Option<&Note>) -> Result<(), String> {
    let path = &source.path;
    let nas = !source.nas;
    if dest.is_some_and(|n| attachments::links(&n.raw) == attachments::links(&source.raw)) {
        attachments::reconcile(loc, &source.raw).await?;
    } else {
        attachments::copy(loc, source.nas, &source.raw).await?;
    }
    if let Some(prev) = dest {
        replace(loc, nas, path, &prev.raw, &prev.etag, &source.raw).await?;
    } else {
        ensure(loc, nas, split(path).0).await?;
        create(loc, nas, path, &source.raw).await?;
    }
    if read(loc, nas, path).await?.0 != source.raw {
        return Err("写入后内容不一致，请重新同步".into());
    }
    Ok(())
}

// 只有新客户端明确移入 NAS 回收站，且可回读完全相同的版本时，才跟随删除。
// 不把目录遗漏当成删除，也不覆盖在离线期间编辑过的本地版本。
async fn in_remote_trash(loc: &Locations, note: &Note) -> Result<bool, String> {
    let mut dir = String::new();
    let parent = split(&note.path).0;
    for part in std::iter::once(TRASH).chain(parent.split('/').filter(|s| !s.is_empty())) {
        if !entries(loc, true, &dir).await?.iter().any(|(n, folder)| *folder && n == part) {
            return Ok(false);
        }
        dir = join(&dir, part);
    }
    let body = attachments::rebase(&note.raw, &join(TRASH, &note.path));
    let hash = version(&body);
    for (name, folder) in entries(loc, true, &dir).await? {
        let file = join(&dir, &name);
        if !folder && super::super::media::matches_trash(&file, &note.path, &hash)
            && read(loc, true, &file).await?.0 == body
            && loc.remote()?.missing(&note.path).await?
        {
            return Ok(true);
        }
    }
    Ok(false)
}

async fn reconcile(
    loc: &Locations,
    path: &str,
    here: bool,
    there: bool,
    base: &mut Baseline,
    report: &mut Report,
) -> Result<(), String> {
    let local = fetch(loc, false, path, here).await?;
    let nas = fetch(loc, true, path, there).await?;
    let a = local.as_ref().map(|n| version(&n.raw));
    let b = nas.as_ref().map(|n| version(&n.raw));
    let action = plan(
        base.hashes.get(path).map(String::as_str),
        a.as_deref(),
        b.as_deref(),
    );
    let hash = match action {
        Plan::Equal => {
            if let Some(note) = &local {
                report.changed |= attachments::reconcile(loc, &note.raw).await?;
            }
            a
        }
        Plan::Conflict => {
            if let (Some(note), None) = (&local, &nas) {
                if base.hashes.get(path) == a.as_ref() && in_remote_trash(loc, note).await? {
                    let _guard = WRITES.lock().await;
                    let to = trash_path(path, &note.raw, chrono::Utc::now().timestamp_millis());
                    transfer(loc, note, &key(false, &to)).await?;
                    base.hashes.remove(path);
                    report.changed = true;
                    return Ok(());
                }
            }
            report.conflicts.push(path.into());
            return Ok(());
        }
        Plan::Upload | Plan::Download => {
            let _guard = WRITES.lock().await;
            let (source, dest) = if action == Plan::Upload {
                (local, nas)
            } else {
                (nas, local)
            };
            let source = source.unwrap();
            if read(loc, source.nas, path).await?.0 != source.raw {
                return Err("同步期间内容有变化".into());
            }
            copy(loc, &source, dest.as_ref()).await?;
            if source.nas {
                report.downloaded += 1;
                b
            } else {
                report.uploaded += 1;
                a
            }
        }
    };
    if let Some(hash) = hash {
        base.hashes.insert(path.into(), hash);
    }
    Ok(())
}

pub(super) async fn synchronize(
    loc: &Locations,
    progress: impl Fn(usize, usize),
) -> Result<Report, String> {
    let mut base = Baseline::load(loc).await?;
    let local = files(loc, false).await?;
    let nas = files(loc, true).await?;
    let mut report = Report::default();
    let total = local.union(&nas).count();
    progress(0, total);
    for (i, path) in local.union(&nas).enumerate() {
        if let Err(e) = reconcile(
            loc,
            path,
            local.contains(path),
            nas.contains(path),
            &mut base,
            &mut report,
        )
        .await
        {
            report.skipped.push(format!("{path}：{e}"))
        }
        progress(i + 1, total);
    }
    if loc.prefs.sync_research {
        if report.conflicts.is_empty() && report.skipped.is_empty() {
            let _guard = WRITES.lock().await;
            if let Err(error) = research_sync::synchronize(loc, &base.hashes, &mut report).await {
                report.skipped.push(format!("研究数据：{error}"));
            }
        } else {
            report
                .skipped
                .push("请先处理摘录冲突或失败项，再同步研究数据。".into());
        }
    }
    base.save(loc)?;
    Ok(report)
}
#[cfg(test)]
async fn run(loc: &Locations) -> Result<Report, String> {
    synchronize(loc, |_, _| {}).await
}

// 由托盘和手动同步共用。报告按库写入，事件只负责刷新当前打开的窗口。
pub async fn run_and_report(
    app: &AppHandle,
    loc: &Locations,
    automatic: bool,
) -> Result<Report, String> {
    let _sync = SYNC.try_lock().ok_or("已有同步正在进行")?;
    let identity = loc.identity();
    let active = current(app)?;
    // 探测和取同步锁之间可能已关闭自动同步或取消研究授权。
    if active.identity() != identity
        || active.label() != loc.label()
        || active.prefs.sync_research != loc.prefs.sync_research
        || (automatic
            && (!active.auto_sync()
                || active.prefs.scheduled_only != loc.prefs.scheduled_only
                || active.prefs.sync_minutes != loc.prefs.sync_minutes))
    {
        return Err("存储位置已变化，请刷新".into());
    }
    let dir = loc.label();
    let store = status::Store::new(app, loc)?;
    let progress = |done: usize, total: usize| {
        if automatic { return; }
        let _ = app.emit_to(
            "library",
            "sync-progress",
            serde_json::json!({
                "dir":dir,"identity":identity,"done":done,"total":total,"automatic":automatic
            }),
        );
    };
    progress(0, 0);
    let mut result = synchronize(loc, progress).await;
    let last_sync = match store.record(&result) {
        Ok(time) => time,
        Err(e) => {
            if let Ok(report) = &mut result {
                report.skipped.push(e);
            }
            None
        }
    };
    let refresh = result.as_ref().is_ok_and(|r| {
        r.changed
            || r.uploaded + r.downloaded > 0
            || !r.conflicts.is_empty()
            || !r.research_conflicts.is_empty()
    });
    let _ = app.emit_to(
        "library",
        "sync-finished",
        serde_json::json!({
            "dir":dir,"identity":identity,"result":result,"automatic":automatic,
            "lastSync":last_sync,"refresh":refresh
        }),
    );
    result
}
#[tauri::command]
pub async fn sync_library(
    app: AppHandle,
    window: WebviewWindow,
    dir: String,
    identity: String,
) -> Result<Report, String> {
    run_and_report(&app, &location(&app, &window, &dir, &identity)?, false).await
}

async fn side(
    loc: &Locations,
    nas: bool,
    path: &str,
    expected: Option<String>,
) -> Result<Option<Note>, String> {
    if let Some(version) = expected {
        let item = Item {
            name: key(nas, path),
            version,
            raw: None,
        };
        return checked(loc, &item, "export").await.map(Some);
    }
    let absent = if nas {
        // 文件 GET 的 404 也可能源于整个共享失联。先检查父目录链，
        // 确认根可访问、各级目录读取成功且确实没有此文件。
        let mut parent = String::new();
        for part in path.split('/') {
            let list = entries(loc, true, &parent).await?;
            if let Some((_, dir)) = list.iter().find(|(name, _)| name == part) {
                if !*dir {
                    return Err("NAS 文件已变化，请刷新".into());
                }
                parent = join(&parent, part);
            } else {
                break;
            }
        }
        loc.remote()?.missing(path).await?
    } else {
        local::missing(&loc.local, path)?
    };
    if absent {
        Ok(None)
    } else {
        Err("文件状态已变化，请刷新后重试".into())
    }
}

// “保留两份”不改写 NAS 原件。先在两边以不覆盖方式创建并校验本地副本，
// 再把原路径对齐到 NAS。中途失败保留已写副本，避免删除最后一份可恢复内容。
async fn save_both(loc: &Locations, note: &Note) -> Result<String, String> {
    let (dir, file) = split(&note.path);
    let stem = &file[..file.len() - 3];
    let mut used = BTreeSet::new();
    for nas in [false, true] {
        for (name, _) in entries(loc, nas, dir).await? {
            used.insert(name.to_lowercase());
        }
    }
    let target = (1..)
        .find_map(|i| {
            let suffix = if i == 1 {
                "（本地副本）.md".to_owned()
            } else {
                format!("（本地副本 {i}）.md")
            };
            let mut trimmed = stem;
            while trimmed.len() + suffix.len() > 255 {
                trimmed = &trimmed[..trimmed.char_indices().next_back()?.0];
            }
            let name = format!("{trimmed}{suffix}");
            (!used.contains(&name.to_lowercase())).then(|| join(dir, &name))
        })
        .ok_or("无法生成副本名称")?;
    if read(loc, false, &note.path).await?.0 != note.raw {
        return Err("本地文件已变化，请刷新后比较".into());
    }
    attachments::copy(loc, false, &note.raw).await?;
    for nas in [false, true] {
        create(loc, nas, &target, &note.raw)
            .await
            .map_err(|e| format!("未覆盖原件，请检查副本 {target}：{e}"))?;
        if read(loc, nas, &target).await?.0 != note.raw {
            return Err(format!("副本校验失败，未覆盖原件，请检查 {target}"));
        }
    }
    Ok(target)
}

async fn resolve(
    loc: &Locations,
    path: &str,
    local_version: Option<String>,
    nas_version: Option<String>,
    winner: &str,
) -> Result<Option<String>, String> {
    validate(path)?;
    let _guard = WRITES.lock().await;
    let mut base = Baseline::load(loc).await?;
    if plan(
        base.hashes.get(path).map(String::as_str),
        local_version.as_deref(),
        nas_version.as_deref(),
    ) != Plan::Conflict
    {
        return Err("冲突状态已变化，请重新同步".into());
    }
    let local = side(loc, false, path, local_version).await?;
    let nas = side(loc, true, path, nas_version).await?;
    let duplicate = if winner == "both" {
        let (Some(local_note), Some(_)) = (&local, &nas) else {
            return Err("请先确认两边的文件都存在".into());
        };
        let target = save_both(loc, local_note).await?;
        base.hashes.insert(target.clone(), version(&local_note.raw));
        Some(target)
    } else {
        None
    };
    let (source, dest) = match winner {
        "local" => (local, nas),
        "nas" | "both" => (nas, local),
        _ => return Err("请选择要保留的版本".into()),
    };
    if let Some(note) = source {
        if read(loc, note.nas, path).await?.0 != note.raw {
            return Err("原件已变化，未覆盖，请刷新后比较".into());
        }
        copy(loc, &note, dest.as_ref()).await?;
        base.hashes.insert(path.into(), version(&note.raw));
    } else if let Some(note) = dest {
        if note.nas {
            super::super::dav::strong_etag(&note.etag)?;
        }
        let to = trash_path(path, &note.raw, chrono::Utc::now().timestamp_millis());
        transfer(loc, &note, &key(note.nas, &to)).await?;
        base.hashes.remove(path);
    }
    base.save(loc)?;
    Ok(duplicate)
}
#[tauri::command]
pub async fn resolve_sync(
    app: AppHandle,
    window: WebviewWindow,
    dir: String,
    identity: String,
    path: String,
    local_version: Option<String>,
    nas_version: Option<String>,
    winner: String,
) -> Result<Option<String>, String> {
    let _sync = SYNC.try_lock().ok_or("已有同步正在进行")?;
    let loc = location(&app, &window, &dir, &identity)?;
    let store = status::Store::new(&app, &loc)?;
    let target = resolve(&loc, &path, local_version, nas_version, &winner).await?;
    crate::clip_scheduler::changed(&loc);
    store
        .resolved(&path)
        .map_err(|_| "冲突已处理，状态记录失败，请重新同步")?;
    Ok(target)
}

#[cfg(test)]
mod tests {
    use super::super::dav_tests::{serve, NOTE};
    use super::*;
    use crate::quick_clip::{
        dav::Dav,
        locations::{Mode, Preferences},
    };
    use std::net::{TcpListener, TcpStream};

    #[test]
    fn sync_three_way_rules() {
        use Plan::*;
        assert_eq!(plan(None, Some("a"), Some("b")), Conflict);
        assert_eq!(plan(None, Some("a"), None), Upload);
        assert_eq!(plan(None, None, Some("b")), Download);
        assert_eq!(plan(Some("a"), Some("a"), Some("b")), Download);
        assert_eq!(plan(Some("a"), Some("b"), Some("a")), Upload);
        assert_eq!(plan(Some("a"), Some("b"), Some("c")), Conflict);
        assert_eq!(plan(Some("a"), Some("b"), Some("b")), Equal);
        assert_eq!(plan(Some("a"), None, Some("a")), Conflict);
        assert_eq!(plan(Some("a"), Some("a"), None), Conflict);
        assert_eq!(plan(Some("a"), Some("b"), None), Conflict);
    }

    #[test]
    fn two_devices_sync_and_explicit_trash() {
        let first = tempfile::tempdir().unwrap();
        let second = tempfile::tempdir().unwrap();
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let peer = std::thread::spawn(move || serve(listener));
        tauri::async_runtime::block_on(async {
            let loc = Locations {
                prefs: Preferences {
                    mode: Mode::NasFirst,
                    ..Default::default()
                },
                local: first.path().to_owned(),
                nas: Some(Dav::mock(format!("http://{addr}/notes/").parse().unwrap())),
            };
            let other = Locations {
                local: second.path().join("new"),
                ..loc.clone()
            };
            local::put(&loc.local, "note.md", NOTE, None).unwrap();
            let report = run(&loc).await.unwrap();
            assert_eq!(report.uploaded, 1);
            assert_eq!(run(&loc).await.unwrap().uploaded, 0);
            assert_eq!(run(&other).await.unwrap().downloaded, 1);
            assert_eq!(local::read(&other.local, "note.md").unwrap().0, NOTE);
            loc.remote()
                .unwrap()
                .delete("note.md", "\"v1\"")
                .await
                .unwrap();
            assert_eq!(run(&loc).await.unwrap().conflicts, ["note.md"]);
            assert!(
                resolve(&loc, "note.md", Some(version("changed")), None, "nas")
                    .await
                    .is_err()
            );
            resolve(&loc, "note.md", Some(version(NOTE)), None, "nas")
                .await
                .unwrap();
            assert!(local::missing(&loc.local, "note.md").unwrap());
            let trash = local::entries(&loc.local, TRASH).unwrap();
            assert_eq!(
                local::read(&loc.local, &join(TRASH, &trash[0].0))
                    .unwrap()
                    .0,
                NOTE
            );
            assert!(run(&loc).await.unwrap().conflicts.is_empty());
        });
        drop(TcpStream::connect(addr).unwrap());
        assert_eq!(peer.join().unwrap(), (None, 1, 1));
    }

    #[test]
    fn restore_history_preserves_bytes_and_rejects_stale_or_modified_versions() {
        let tmp = tempfile::tempdir().unwrap();
        let loc = Locations {
            prefs: Default::default(),
            local: tmp.path().join("nested".repeat(18)),
            nas: None,
        };
        tauri::async_runtime::block_on(async {
            fs::create_dir_all(&loc.local).unwrap();
            let name = "local:note.md";
            local::put(&loc.local, "note.md", NOTE, None).unwrap();
            assert!(history(&loc, name).await.unwrap().is_empty());
            let mut item = Item {
                name: name.into(),
                version: version(NOTE),
                raw: Some("edited".into()),
            };
            apply(
                &loc,
                "edit",
                vec![Item {
                    name: item.name.clone(),
                    version: item.version.clone(),
                    raw: item.raw.clone(),
                }],
                "",
                None,
            )
            .await
            .unwrap();
            let prev = history(&loc, name).await.unwrap().pop().unwrap();
            assert_eq!(prev.raw, NOTE);
            assert!(restore(&loc, &item, &prev.id).await.is_err());
            let edited = local::read(&loc.local, "note.md").unwrap().0;
            item.version = version(&edited);
            restore(&loc, &item, &prev.id).await.unwrap();
            assert_eq!(local::read(&loc.local, "note.md").unwrap().0, NOTE);
            assert_eq!(history(&loc, name).await.unwrap().len(), 2);
            local::put(
                &loc.local,
                &join(&history_dir("note.md"), &prev.id),
                "tampered",
                Some(NOTE),
            )
            .unwrap();
            assert!(revision(&loc, false, "note.md", &prev.id).await.is_err());
            assert!(revision(&loc, false, "note.md", "../note.md")
                .await
                .is_err());
            assert!(history(&loc, "local:.magpieclip-sync/b.md").await.is_err());
        });
    }
}

#[cfg(test)]
mod conflicts {
    use super::*;
    use crate::quick_clip::{
        dav::Dav,
        locations::{Mode, Preferences},
    };
    use std::{
        cell::RefCell,
        io::{BufRead, BufReader, Read, Write},
        net::{TcpListener, TcpStream},
    };

    // 原路径的 NAS 版本只读，副本路径已存在另一个同名文件。
    fn serve(listener: TcpListener) -> BTreeMap<String, String> {
        let mut files = BTreeMap::from([
            ("note.md".to_string(), "NAS 版本".to_string()),
            ("note（本地副本）.md".to_string(), "旧副本".to_string()),
        ]);
        for socket in listener.incoming() {
            let mut conn = socket.unwrap();
            conn.set_read_timeout(Some(std::time::Duration::from_secs(5)))
                .unwrap();
            let mut reader = BufReader::new(&conn);
            let mut first = String::new();
            if reader.read_line(&mut first).unwrap() == 0 {
                break;
            }
            let mut fields = first.split_whitespace();
            let method = fields.next().unwrap();
            let path = fields.next().unwrap().strip_prefix("/notes/").unwrap();
            let name = percent_encoding::percent_decode_str(path)
                .decode_utf8()
                .unwrap()
                .into_owned();
            let mut headers = String::new();
            while !headers.ends_with("\r\n\r\n") {
                assert!(reader.read_line(&mut headers).unwrap() > 0);
            }
            let headers = headers.to_lowercase();
            let len = headers
                .lines()
                .find_map(|s| s.strip_prefix("content-length: "))
                .unwrap_or("0")
                .parse()
                .unwrap();
            let mut data = vec![0; len];
            reader.read_exact(&mut data).unwrap();
            let (code, body) = match method {
                "PROPFIND" => {
                    let items=files.keys().map(|name|format!("<response><href>/notes/{name}</href><propstat><prop><resourcetype/></prop></propstat></response>")).collect::<String>();
                    (
                        207,
                        format!("<multistatus xmlns=\"DAV:\">{items}</multistatus>"),
                    )
                }
                "GET" => match files.get(&name) {
                    Some(raw) => (200, raw.clone()),
                    None => (403, String::new()),
                },
                "PUT" => {
                    assert!(headers.contains("if-none-match: *"));
                    assert_eq!(name, "note（本地副本 2）.md");
                    assert!(files
                        .insert(name, String::from_utf8(data).unwrap())
                        .is_none());
                    (201, String::new())
                }
                _ => panic!("unexpected write {method} {path}"),
            };
            write!(conn,"HTTP/1.1 {code} Test\r\nETag: \"v1\"\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",body.len()).unwrap();
        }
        files
    }

    #[test]
    fn keep_both_rechecks_preview_preserves_collision_and_resyncs_once() {
        let tmp = tempfile::tempdir().unwrap();
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let peer = std::thread::spawn(move || serve(listener));
        tauri::async_runtime::block_on(async {
            let loc = Locations {
                local: tmp.path().to_owned(),
                prefs: Preferences {
                    mode: Mode::LocalFirst,
                    ..Default::default()
                },
                nas: Some(Dav::mock(format!("http://{addr}/notes/").parse().unwrap())),
            };
            local::put(&loc.local, "note.md", "本地版本", None).unwrap();
            let progress = RefCell::new(Vec::new());
            let result = synchronize(&loc, |done, total| {
                progress.borrow_mut().push((done, total))
            })
            .await
            .unwrap();
            assert_eq!(progress.into_inner(), vec![(0, 2), (1, 2), (2, 2)]);
            assert_eq!(result.conflicts, ["note.md"]);
            let old = Some(version("本地版本"));
            assert!(resolve(
                &loc,
                "note.md",
                old.clone(),
                Some(version("预览时的 NAS 版本")),
                "both"
            )
            .await
            .is_err());
            assert!(side(&loc, true, "denied.md", None).await.is_err());
            let path = resolve(&loc, "note.md", old, Some(version("NAS 版本")), "both")
                .await
                .unwrap()
                .unwrap();
            assert_eq!(path, "note（本地副本 2）.md");
            assert_eq!(local::read(&loc.local, &path).unwrap().0, "本地版本");
            assert_eq!(local::read(&loc.local, "note.md").unwrap().0, "NAS 版本");
            assert_eq!(
                history(&loc, "local:note.md").await.unwrap()[0].raw,
                "本地版本"
            );
            let again = run(&loc).await.unwrap();
            assert!(again.conflicts.is_empty() && again.skipped.is_empty());
            assert_eq!((again.uploaded, again.downloaded), (0, 0));
        });
        drop(TcpStream::connect(addr).unwrap());
        let saved = peer.join().unwrap();
        assert_eq!(saved.len(), 3);
        assert_eq!(saved["note.md"], "NAS 版本");
        assert_eq!(saved["note（本地副本）.md"], "旧副本");
        assert_eq!(saved["note（本地副本 2）.md"], "本地版本");
    }
}
