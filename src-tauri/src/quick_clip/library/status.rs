//! 读取状态和同步报告独立保存，关闭知识库窗口不丢失托盘同步的结果。
//! 只读快照在软件私有数据目录，绝不进入文件同步清单、回收站或写入路径。
use super::*;
use crate::quick_clip::locations::Mode;
use std::{
    io::{BufWriter, Write},
    path::{Path, PathBuf},
    sync::{atomic::{AtomicU64, Ordering}, Mutex},
};

static SEQUENCE: AtomicU64 = AtomicU64::new(0);
static METRICS: Mutex<()> = Mutex::new(());
static READ_ONLY: Mutex<Option<String>> = Mutex::new(None);

pub(super) fn begin_read() -> u64 {
    SEQUENCE.fetch_add(1, Ordering::AcqRel) + 1
}
pub(super) fn read_sequence() -> u64 {
    SEQUENCE.load(Ordering::Acquire)
}

pub(super) fn check_writable(loc: &Locations, identity: &str) -> Result<(), String> {
    if loc.identity() != identity {
        return Err("知识库账号或位置已变更，请刷新后重试".into());
    }
    if READ_ONLY.lock().unwrap().as_deref() == Some(identity) {
        return Err("离线副本仅供阅读，请重新连接 NAS 后刷新".into());
    }
    Ok(())
}

#[derive(Default, Serialize, Deserialize)]
struct Metrics {
    last_read: Option<i64>,
    last_sync: Option<i64>,
    estimated: Option<u64>,
    report: Option<Result<sync::Report, String>>,
}

#[derive(Serialize, Deserialize)]
struct Snapshot<R, F> {
    identity: String,
    rows: R,
    folders: F,
}

pub(in crate::quick_clip) struct Store {
    dir: PathBuf,
    identity: String,
}
fn save(path: &Path, data: &impl Serialize) -> std::io::Result<()> {
    let dir = path.parent().unwrap();
    fs::create_dir_all(dir)?;
    let dir = fs::canonicalize(dir)?;
    let mut tmp = tempfile::NamedTempFile::new_in(&dir)?;
    {
        let mut writer = BufWriter::new(tmp.as_file_mut());
        serde_json::to_writer(&mut writer, data)?;
        writer.flush()?;
    }
    tmp.as_file().sync_all()?;
    tmp.persist(dir.join(path.file_name().unwrap()))?;
    Ok(())
}

impl Store {
    pub(in crate::quick_clip) fn new(app: &AppHandle, loc: &Locations) -> Result<Self, String> {
        let root = app
            .path()
            .app_local_data_dir()
            .map_err(|_| "无法定位本机应用目录")?;
        Ok(Self {
            dir: root.join("clip-libraries"),
            identity: loc.identity(),
        })
    }
    fn file(&self, ext: &str) -> PathBuf {
        self.dir.join(format!("{}.{ext}", self.identity))
    }
    fn read_metrics(&self) -> Metrics {
        fs::read(self.file("state"))
            .ok()
            .and_then(|data| serde_json::from_slice(&data).ok())
            .unwrap_or_default()
    }
    fn update(&self, edit: impl FnOnce(&mut Metrics)) -> Result<Metrics, String> {
        let _lock = METRICS.lock().unwrap();
        let mut m = self.read_metrics();
        edit(&mut m);
        save(&self.file("state"), &m).map_err(|_| "无法保存知识库状态，请检查本机可用空间")?;
        Ok(m)
    }
    pub(super) fn record(&self, result: &Result<sync::Report, String>) -> Result<Option<i64>, String> {
        let saved = self.update(|m| {
            if matches!(result, Ok(r) if r.conflicts.is_empty() && r.skipped.is_empty()) {
                m.last_sync = Some(chrono::Utc::now().timestamp_millis());
            }
            m.report = Some(result.clone());
        })?;
        Ok(saved.last_sync)
    }
    pub(super) fn resolved(&self, path: &str) -> Result<(), String> {
        self.update(|m| {
            if let Some(Ok(r)) = &mut m.report {
                r.conflicts.retain(|p| p != path);
            }
        })?;
        Ok(())
    }
    pub(super) fn media(&self) -> PathBuf {
        self.file("media")
    }
    pub(in crate::quick_clip) fn clear(&self) -> Result<(), String> {
        match fs::remove_dir_all(self.media()) {
            Ok(()) => (),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => (),
            Err(_) => return Err("无法清理离线附件".into()),
        }
        match fs::remove_file(self.file("snapshot")) {
            Ok(()) => Ok(()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(_) => Err("离线副本清理失败，请检查本机文件权限".into()),
        }
    }
    pub(in crate::quick_clip) fn info(&self) -> (u64, Option<i64>, Option<u64>) {
        let meta = fs::symlink_metadata(self.file("snapshot"))
            .ok()
            .filter(|m| m.is_file());
        let time = meta
            .as_ref()
            .and_then(|m| m.modified().ok())
            .map(|t| chrono::DateTime::<chrono::Utc>::from(t).timestamp_millis());
        (
            meta.map_or(0, |m| m.len())
                + fs::read_dir(self.media().join("attachments"))
                    .into_iter()
                    .flatten()
                    .filter_map(|e| e.ok()?.metadata().ok())
                    .map(|m| m.len())
                    .sum::<u64>(),
            time,
            self.read_metrics().estimated,
        )
    }
    fn save_snapshot(&self, listing: &Listing) -> Result<(), String> {
        let cache = Snapshot {
            identity: self.identity.clone(),
            rows: listing
                .rows
                .iter()
                .filter(|r| r.trash.is_none())
                .collect::<Vec<_>>(),
            folders: &listing.folders,
        };
        save(&self.file("snapshot"), &cache)
            .map_err(|_| "无法更新离线副本，已保留上次完整内容，请检查本机可用空间".into())
    }
    fn restore(&self, listing: &mut Listing) -> Result<bool, String> {
        let file = self.file("snapshot");
        let error = "无法读取本机离线副本，请连接 NAS 后重新加载";
        match fs::symlink_metadata(&file) {
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(false),
            Ok(m) if m.is_file() => (),
            _ => return Err(error.into()),
        }
        let data = std::io::BufReader::new(fs::File::open(file).map_err(|_| error)?);
        let cache: Snapshot<Vec<Row>, Vec<String>> =
            serde_json::from_reader(data).map_err(|_| error)?;
        if cache.identity != self.identity
            || cache.rows.iter().any(|row| {
                row.trash.is_some()
                    || row.raw.len() > MAX_BYTES
                    || !row.name.starts_with("nas:")
                    || version(&row.raw) != row.version
            })
        {
            return Err(error.into());
        }
        listing.rows = cache.rows;
        listing.folders = cache.folders;
        Ok(true)
    }
    pub(super) fn finish_read(&self, loc: &Locations, nas: &str, out: &mut Listing) {
        let enabled = loc.prefs.mode == Mode::Nas && loc.prefs.offline_cache;
        let complete =
            out.errors.is_empty() && out.skipped == 0 && matches!(nas, "online" | "disabled");
        let mut readonly = false;
        let state = if complete {
            let estimated = out
                .rows
                .iter()
                .filter(|r| r.trash.is_none() && r.name.starts_with("nas:"))
                .map(|r| r.raw.len() as u64)
                .sum();
            if enabled {
                if let Err(e) = self.save_snapshot(out) {
                    out.errors.push(e);
                }
            }
            self.update(|m| {
                m.last_read = Some(chrono::Utc::now().timestamp_millis());
                m.estimated = (loc.prefs.mode != Mode::Local).then_some(estimated);
            })
            .unwrap_or_else(|e| {
                out.errors.push(e);
                self.read_metrics()
            })
        } else {
            if enabled
                && (matches!(nas, "login" | "offline")
                    || (nas == "partial" && out.rows.iter().all(|r| r.trash.is_some())))
            {
                match self.restore(out) {
                    Ok(value) => readonly = value,
                    Err(e) => out.errors.push(e),
                }
            }
            self.read_metrics()
        };
        *READ_ONLY.lock().unwrap() = readonly.then(|| self.identity.clone());
        let (bytes, cached_at, _) = self.info();
        out.status = serde_json::json!({
            "service":loc.prefs.mode != Mode::Local && loc.nas.as_ref().is_some_and(|d|d.manages_research()),
            "hasNasConnection": !loc.prefs.address.is_empty(),
            "sharedResearch":loc.prefs.mode == Mode::Nas || (loc.order().len()==2 && loc.prefs.sync_research),
            "identity": self.identity, "mode":loc.prefs.mode, "nas":nas, "readonly":readonly,
            "cachedAt":cached_at,"cacheBytes":bytes,"lastRead":state.last_read,
            "lastSync":state.last_sync,"report":state.report
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::quick_clip::locations::Preferences;

    fn remote_cache(tmp: &Path) -> (Locations, Store) {
        let prefs = Preferences {
            mode: Mode::Nas,
            address: "https://test.invalid/notes/".into(),
            user: "test".into(),
            ..Default::default()
        };
        let loc = Locations {
            local: tmp.to_owned(),
            prefs,
            nas: None,
        };
        let store = Store {
            dir: tmp.join("snapshots"),
            identity: loc.identity(),
        };
        (loc, store)
    }
    fn note(raw: &str) -> Listing {
        Listing {
            dir: String::new(),
            rows: vec![Row {
                name: "nas:work/a.md".into(),
                raw: raw.into(),
                version: version(raw),
                date: "2026-12-18".into(),
                trash: None,
            }],
            folders: vec!["nas:".into(), "nas:work".into()],
            skipped: 0,
            errors: vec![],
            status: serde_json::Value::Null,
        }
    }
    #[test]
    fn snapshots_require_consent_and_complete_reads_and_survive_restart() {
        let tmp = tempfile::tempdir().unwrap();
        let (mut loc, store) = remote_cache(tmp.path());
        let raw = "---\nimage: \"data:image/png;base64,AAAA\"\n---\n正文";
        let mut listing = note(raw);
        store.finish_read(&loc, "online", &mut listing);
        assert_eq!(store.info(), (0, None, Some(raw.len() as u64)));
        assert!(!fs::read_to_string(store.file("state"))
            .unwrap()
            .contains("正文"));
        loc.prefs.offline_cache = true;
        listing.rows.push(Row {
            name: "nas:.magpieclip-trash/b.md".into(),
            raw: "回收站".into(),
            version: String::new(),
            date: String::new(),
            trash: Some(TrashInfo {
                original: "nas:b.md".into(),
                deleted_at: 1,
            }),
        });
        store.finish_read(&loc, "online", &mut listing);
        let (bytes, when, _) = store.info();
        assert!(bytes > 0 && when.is_some());
        let mut partial = note("新内容");
        partial.skipped = 1;
        store.finish_read(&loc, "partial", &mut partial);
        let (_, restarted) = remote_cache(tmp.path());
        let mut loaded = note("不可用");
        loaded.rows.clear();
        restarted.finish_read(&loc, "login", &mut loaded);
        assert_eq!(loaded.status["readonly"], true);
        assert_eq!(loaded.rows.len(), 1);
        assert_eq!(loaded.rows[0].raw, raw);
        assert!(check_writable(&loc, &loc.identity()).is_err());
        restarted.finish_read(&loc, "online", &mut loaded);
        assert!(check_writable(&loc, &loc.identity()).is_ok());
        restarted.clear().unwrap();
        assert!(!store.restore(&mut loaded).unwrap());
    }
    #[test]
    fn isolate_cache_by_user_and_root_and_reject_corrupt_cache() {
        let tmp = tempfile::tempdir().unwrap();
        let (mut loc, store) = remote_cache(tmp.path());
        let mut listing = note("原始内容");
        store.save_snapshot(&listing).unwrap();
        let id = loc.identity();
        loc.prefs.user = "second".into();
        let other = Store {
            dir: store.dir.clone(),
            identity: loc.identity(),
        };
        assert!(!other.restore(&mut listing).unwrap());
        assert!(check_writable(&loc, &id).is_err());
        fs::copy(store.file("snapshot"), other.file("snapshot")).unwrap();
        assert!(other.restore(&mut listing).is_err());
        loc.prefs.user = "test".into();
        loc.prefs.address.push_str("more/");
        assert_ne!(loc.identity(), id);
        let cache = fs::read_to_string(store.file("snapshot")).unwrap();
        fs::write(store.file("snapshot"), cache.replace("原始内容", "被篡改")).unwrap();
        assert!(store.restore(&mut listing).is_err());
    }
    #[test]
    fn report_persists_and_conflicts_do_not_advance_last_success() {
        let tmp = tempfile::tempdir().unwrap();
        let (_, store) = remote_cache(tmp.path());
        store.record(&Ok(sync::Report::default())).unwrap();
        let last = store.read_metrics().last_sync.unwrap();
        store
            .record(&Ok(sync::Report {
                conflicts: vec!["abc.md".into(), "x.md".into()],
                ..Default::default()
            }))
            .unwrap();
        let (_, restarted) = remote_cache(tmp.path());
        restarted.resolved("abc.md").unwrap();
        let latest = restarted.read_metrics();
        assert_eq!(latest.last_sync, Some(last));
        assert_eq!(latest.report.unwrap().unwrap().conflicts, ["x.md"]);
        store.record(&Err("网络异常".to_owned())).unwrap();
        assert_eq!(restarted.read_metrics().last_sync, Some(last));
        assert!(matches!(restarted.read_metrics().report, Some(Err(_))));
    }
}
