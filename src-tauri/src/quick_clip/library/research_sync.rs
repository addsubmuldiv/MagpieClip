//! 两个位置独立建索引。只交换用户编辑的研究文件，在本机 ID 空间做三方比较。
//! 先同时验证两份文件，再以原内容为条件写入。中断后按最后一致的版本重试。
use super::*;
use research_ids::Ids;
use std::collections::BTreeMap;

const FILES: [&str; 2] = ["schema.md", "feed.md"];

struct Pair {
    path: String,
    baseline: String,
    base: Option<String>,
    local: Option<String>,
    remote: Option<String>,
}

fn digest(raw: &Option<String>) -> Option<String> {
    raw.as_deref().map(version)
}

impl Pair {
    async fn load(loc: &Locations, file: &str) -> Result<Self, String> {
        if !FILES.contains(&file) || !loc.prefs.sync_research || loc.order().len() != 2 {
            return Err("请先启用研究数据同步".into());
        }
        let key = version(&format!("{}\n{}", loc.prefs.address, loc.prefs.user));
        let baseline = format!(".magpieclip-sync/{key}-{file}");
        let path = format!(".magpieclip-research/{file}");
        Ok(Self {
            base: research::load(loc, false, &baseline).await?,
            local: research::load(loc, false, &path).await?,
            remote: research::load(loc, true, &path).await?,
            path,
            baseline,
        })
    }
    fn backup(&self, loc: &Locations, file: &str) -> Result<(), String> {
        for raw in [&self.local, &self.remote].into_iter().flatten() {
            let name = format!(".magpieclip-sync/backup-{}-{file}", version(raw));
            if local::missing(&loc.local, &name)? {
                local::put(&loc.local, &name, raw, None)?;
            }
            if local::read(&loc.local, &name)?.0 != *raw {
                return Err("研究备份校验失败".into());
            }
        }
        Ok(())
    }
    async fn save(&self, loc: &Locations, local: &str, remote: &str) -> Result<(), String> {
        // 即使内容相同也检查读取后的并发编辑，不能把旧值记为共同版本。
        research::write_page(loc, true, &self.path, self.remote.as_deref(), remote).await?;
        research::write_page(loc, false, &self.path, self.local.as_deref(), local).await?;
        if self.base.as_deref() != Some(local) {
            local::put(&loc.local, &self.baseline, local, self.base.as_deref())?;
        }
        Ok(())
    }
}

pub(super) async fn synchronize(
    loc: &Locations,
    hashes: &BTreeMap<String, String>,
    report: &mut sync::Report,
) -> Result<(), String> {
    let ids = Ids::load(loc, hashes).await?;
    let mut plans = Vec::new();
    for file in FILES {
        let pair = Pair::load(loc, file).await?;
        let translated = pair
            .remote
            .as_deref()
            .map(|s| ids.translate(file, s, false))
            .transpose()?;
        match research_merge::merge(
            file,
            pair.base.as_deref(),
            pair.local.as_deref(),
            translated.as_deref(),
        ) {
            Ok(Some(local)) => {
                let remote = if translated.as_ref() == Some(&local) {
                    pair.remote.clone().unwrap()
                } else {
                    ids.translate(file, &local, true)?
                };
                research_merge::validate(file, &remote)?;
                plans.push((pair, local, remote));
            }
            Ok(None) => {}
            Err(reason) => {
                report.research_conflicts.push(file.into());
                report.skipped.push(reason);
            }
        }
    }
    if report.research_conflicts.is_empty() {
        for (pair, local, remote) in plans {
            report.changed |=
                pair.local.as_ref() != Some(&local) || pair.remote.as_ref() != Some(&remote);
            pair.save(loc, &local, &remote).await?;
        }
        report.research_synced = true;
    }
    Ok(())
}

#[tauri::command]
pub async fn compare_research(
    app: AppHandle,
    window: WebviewWindow,
    dir: String,
    identity: String,
    file: String,
) -> Result<serde_json::Value, String> {
    let loc = sync::location(&app, &window, &dir, &identity)?;
    let pair = Pair::load(&loc, &file).await?;
    Ok(serde_json::json!({
        "local":pair.local,"nas":pair.remote,
        "localVersion":digest(&pair.local),"nasVersion":digest(&pair.remote)
    }))
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn resolve_research(
    app: AppHandle,
    window: WebviewWindow,
    dir: String,
    identity: String,
    file: String,
    local_version: Option<String>,
    nas_version: Option<String>,
    winner: String,
) -> Result<(), String> {
    let _sync = sync::SYNC.try_lock().ok_or("已有同步正在进行")?;
    let _guard = WRITES.lock().await;
    let loc = sync::location(&app, &window, &dir, &identity)?;
    let base = sync::Baseline::load(&loc).await?;
    let pair = Pair::load(&loc, &file).await?;
    if digest(&pair.local) != local_version || digest(&pair.remote) != nas_version {
        return Err("研究数据已变化，请重新比较。".into());
    }
    let ids = Ids::load(&loc, &base.hashes).await?;
    let (local, remote) = match winner.as_str() {
        "local" => {
            let raw = pair.local.as_deref().ok_or("未找到本地版本")?;
            (raw.to_owned(), ids.translate(&file, raw, true)?)
        }
        "nas" => {
            let raw = pair.remote.as_deref().ok_or("未找到 NAS 版本")?;
            (ids.translate(&file, raw, false)?, raw.to_owned())
        }
        _ => return Err("请选择保留哪个版本".into()),
    };
    research_merge::validate(&file, &local)?;
    research_merge::validate(&file, &remote)?;
    pair.backup(&loc, &file)?;
    pair.save(&loc, &local, &remote).await
}

#[cfg(all(test, any(windows, target_os = "macos")))]
pub(in crate::quick_clip) async fn roundtrip(dav: crate::quick_clip::dav::Dav) {
    use crate::quick_clip::locations::{Mode, Preferences};
    use serde_json::json;
    let first = tempfile::tempdir().unwrap();
    let second = tempfile::tempdir().unwrap();
    let device = |dir: &tempfile::TempDir| Locations {
        prefs: Preferences {
            mode: Mode::LocalFirst,
            sync_research: true,
            ..Default::default()
        },
        local: dir.path().into(),
        nas: Some(dav.clone()),
    };
    let a = device(&first);
    let b = device(&second);
    let feed = ".magpieclip-research/feed.md";
    let rules = ".magpieclip-research/schema.md";
    assert!(dav.list().await.unwrap().is_empty());
    for path in [feed, rules] {
        assert!(dav.missing(path).await.unwrap());
    }
    // 两个独立桌面库，完整核对间隔设为 15 分钟。只向写入端发送保存事件，
    // 另一端必须从 HTTPS 变化标记发现新增，不能靠主动同步或定时兜底通过。
    use std::{sync::mpsc, time::Duration};
    let start = |mut loc: Locations| {
        loc.prefs.sync_minutes = 15;
        let (tx, rx) = mpsc::channel();
        let (out, reports) = mpsc::channel();
        let thread = std::thread::spawn(move || {
            crate::clip_scheduler::worker(
                rx,
                || Ok(loc.clone()),
                |library| {
                    let result =
                        tauri::async_runtime::block_on(sync::synchronize(library, |_, _| {}));
                    out.send(result.clone()).unwrap();
                    result
                },
            );
        });
        (tx, reports, thread)
    };
    let (writer, sent, ta) = start(a.clone());
    let (reader, received, tb) = start(b.clone());
    let wait = Duration::from_secs(12);
    for reports in [&sent, &received] {
        assert!(reports.recv_timeout(wait).unwrap().unwrap().research_synced);
    }
    let raw = "---\ntitle: \"跨设备\"\n---\n\n自动同步验证";
    assert_eq!(a.save(raw).await.unwrap(), "已保存到本地");
    writer.send(a.identity()).unwrap();
    assert_eq!(sent.recv_timeout(wait).unwrap().unwrap().uploaded, 1);
    assert_eq!(received.recv_timeout(wait).unwrap().unwrap().downloaded, 1);
    let names = dav.list().await.unwrap();
    assert_eq!(names.len(), 1);
    assert_eq!(local::read(&b.local, &names[0]).unwrap().0, raw);
    drop((writer, reader));
    ta.join().unwrap();
    tb.join().unwrap();
    async fn sync_ok(loc: &Locations) {
        let report = sync::synchronize(loc, |_, _| {}).await.unwrap();
        assert!(report.research_synced, "{:?}", report.skipped);
    }
    let page = |value: serde_json::Value| format!("# 研究\n\n~~~json\n{value}\n~~~\n");
    let schema = page(
        json!({"format":1,"topics":[{"id":"t","title":"研究","terms":[],"exclude":[],"question":""}],"assign":{"d":["t"]}}),
    );
    let data = page(
        json!({"format":1,"actions":{},"muted":[],"analyses":[],"hypotheses":[{
            "id":"h","doc":"d","topics":["t"],"status":"待验证","text":"问题",
            "sources":[{"id":"d","version":"v","quote":"原文"}],"experiments":[]
        }]}),
    );
    research::write_page(&a, false, rules, None, &schema)
        .await
        .unwrap();
    research::write_page(&a, false, feed, None, &data)
        .await
        .unwrap();
    sync_ok(&a).await;
    sync_ok(&b).await;
    assert_eq!(local::read(&b.local, rules).unwrap().0, schema);
    for (loc, id) in [(&a, "left"), (&b, "right")] {
        let record = json!({"id":id,"at":1,"title":id});
        let next = data.replace("\"experiments\":[]", &format!("\"experiments\":[{record}]"));
        local::put(&loc.local, feed, &next, Some(&data)).unwrap();
    }
    sync_ok(&a).await;
    sync_ok(&b).await;
    sync_ok(&a).await;
    let merged = dav.read(feed).await.unwrap().0;
    assert!(merged.contains("left") && merged.contains("right"));
    for loc in [&a, &b] {
        assert_eq!(local::read(&loc.local, feed).unwrap().0, merged);
    }
    for (loc, title) in [(&a, "甲"), (&b, "乙")] {
        local::put(
            &loc.local,
            rules,
            &schema.replace("研究", title),
            Some(&schema),
        )
        .unwrap();
    }
    sync_ok(&a).await;
    let report = sync::synchronize(&b, |_, _| {}).await.unwrap();
    assert_eq!(report.research_conflicts, ["schema.md"]);
    assert!(!report.research_synced);
    assert!(dav.read(rules).await.unwrap().0.contains("甲"));
    assert!(local::read(&b.local, rules).unwrap().0.contains("乙"));
}
