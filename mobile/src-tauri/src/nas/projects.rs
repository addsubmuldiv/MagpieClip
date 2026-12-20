// 个人库中可能有手机未下载的原文。先分页读取目录，确认时再次核对目录和每条记录的版本。
// 只处理用户看到的记录，不按文件夹递归删除，不删除其他记录可能共用的附件。
use super::*;
use serde_json::{json, Value};
const CHANGED: &str = "项目已变化，请刷新后重试。";
const PARTIAL: &str = "删除未完成，部分记录可能已删除。请刷新后核对。";
const SCHEMA: &str = ".magpieclip-research/schema.md";
const STATE: &str = ".magpieclip-research/state.md";

fn visible(path: &str) -> bool {
    path.to_ascii_lowercase().ends_with(".md")
        && !path.contains('\\')
        && path.split('/').all(|s| {
            !s.is_empty() && !s.starts_with(['.', '@']) && s != "#recycle" && s != "attachments"
        })
}
async fn catalog(remote: &Remote) -> Result<(BTreeMap<String, String>, String)> {
    let mut manifest: BTreeMap<String, String> =
        serde_json::from_value(remote.json("/v1/changes?after=-1").await?["changes"].take())
            .map_err(|_| INVALID)?;
    manifest.retain(|name, _| visible(name) || name == SCHEMA || name == STATE);
    let stamp = digest(serde_json::to_vec(&manifest).map_err(|_| INVALID)?);
    Ok((manifest, stamp))
}

async fn page(db: &Db, p: &Profile, data: &Value) -> Result<Value> {
    let remote = p.remote()?;
    let (manifest, stamp) = catalog(&remote).await?;
    let offset = data["offset"].as_u64().unwrap_or(0) as usize;
    if offset > 0 && data["manifest"] != stamp {
        return Err(CHANGED.into());
    }
    let copies: BTreeMap<_, _> = rows(db, &p.scope())?
        .into_iter()
        .map(|r| (r.path.clone(), r))
        .collect();
    // 首页只补充尚无本机副本的原文，不把同步中的旧版再列一次。
    let feed = data["feed"] == true;
    let mut result = vec![];
    let mut bytes = 0;
    let mut next = None;
    for (path, version) in manifest
        .iter()
        .filter(|(path, _)| path.as_str() != SCHEMA &&
            (!feed || (path.as_str() != STATE && !copies.contains_key(*path))))
        .skip(offset)
    {
        if bytes >= 4 * 1024 * 1024 {
            next = Some(offset + result.len());
            break;
        }
        let cached = if let Some(row) = copies.get(path) {
            local(db, |s| raw(s, &row.id))
                .ok()
                .filter(|text| digest(text) == *version)
        } else {
            None
        };
        let raw = match cached {
            Some(text) => text,
            None => String::from_utf8(remote.fetch(path, version).await?).map_err(|_| INVALID)?,
        };
        bytes += raw.len();
        result.push(json!({"name":format!("nas:{path}"),"version":version,"raw":raw}));
    }
    Ok(json!({"rows":result,"next":next,"manifest":stamp}))
}

#[derive(Deserialize)]
struct Target {
    name: String,
    version: String,
}
fn check_local(s: &Store, id: &str, version: &str) -> store::Result<()> {
    let exists: bool = s.db.query_row(
        "SELECT EXISTS(SELECT 1 FROM records WHERE id=?1)",
        [id],
        |r| r.get(0),
    )?;
    if !exists || digest(raw(s, id)?) != version {
        return Err(CHANGED.into());
    }
    Ok(())
}
pub(super) fn erase(s: &Store, id: &str, version: &str) -> store::Result<()> {
    check_local(s, id, version)?;
    let tx = s.db.unchecked_transaction()?;
    tx.execute("DELETE FROM replicas WHERE id=?1", [id])?;
    tx.execute("DELETE FROM records WHERE id=?1", [id])?;
    let file = s.root.join(format!("library/{id}.md"));
    let tomb = tempfile::NamedTempFile::new_in(&s.root)?;
    fs::rename(&file, tomb.path())?;
    if let Err(e) = tx.commit() {
        fs::rename(tomb.path(), file)?;
        return Err(e.into());
    }
    // 这个目录只存该记录独占的原图。按摘要共用的附件由库统一管理。
    let originals = s.root.join("originals").join(id);
    if originals.is_dir() {
        let _ = fs::remove_dir_all(originals);
    }
    Ok(())
}
pub async fn run(db: &Db, profile: Option<&Profile>, scope: &str, data: Value) -> Result<Value> {
    let personal = scope != "iphone-local";
    if personal && !profile.is_some_and(|p| p.scope() == scope) {
        return Err("个人库已切换。".into());
    }
    if data["action"] == "sources" && personal {
        return page(db, profile.ok_or(DENIED)?, &data).await;
    }
    if data["action"] != "deleteRecords" {
        return Err(INVALID.into());
    }
    let records: Vec<Target> =
        serde_json::from_value(data["records"].clone()).map_err(|_| INVALID)?;
    let bound = profile.map(Profile::scope).unwrap_or_default();
    if data.get("expectedScope").is_some_and(|value| value != &bound) {
        return Err(CHANGED.into());
    }
    let copies = rows(db, &bound)?;
    let mut paths = BTreeSet::new();
    let mut operations = vec![];
    for Target { name, version } in records {
        if !paths.insert(name.clone())
            || version.len() != 64
            || !version.bytes().all(|c| c.is_ascii_hexdigit())
        {
            return Err(INVALID.into());
        }
        let (id, path, row) = if personal {
            let path = name
                .strip_prefix("nas:")
                .filter(|s| visible(s))
                .ok_or(INVALID)?;
            let row = copies.iter().find(|r| r.path == path);
            (row.map(|r| r.id.clone()), Some(path.to_owned()), row)
        } else {
            let id = name
                .strip_prefix("local:")
                .and_then(|s| s.strip_suffix(".md"))
                .filter(|s| store::valid_id(s))
                .ok_or(INVALID)?;
            let row = copies.iter().find(|r| r.id == id);
            (
                Some(id.to_owned()),
                row.filter(|r| r.base.is_some()).map(|r| r.path.clone()),
                row,
            )
        };
        if let Some(r) = row {
            if r.conflict.is_some()
                || r.base.is_some() && (r.dirty || r.base.as_ref() != Some(&version))
                || personal && r.base.is_none()
            {
                return Err("记录尚未同步，请先同步并处理冲突。".into());
            }
        }
        if let Some(id) = &id {
            local(db, |s| check_local(s, id, &version)).map_err(|_| CHANGED)?;
        }
        operations.push((id, path, version));
    }
    let remote = if personal || operations.iter().any(|(_, path, _)| path.is_some()) {
        let remote = profile.ok_or(DENIED)?.remote()?;
        let (manifest, stamp) = catalog(&remote).await?;
        if personal
            && (data["manifest"] != stamp
                || manifest.get(SCHEMA).map(String::as_str) != data["version"].as_str()
                || data["raw"]
                    .as_str()
                    .is_none_or(|s| s.is_empty() || s.len() > LIMIT))
        {
            return Err(CHANGED.into());
        }
        for (_, path, version) in &operations {
            if let Some(path) = path {
                if !visible(path) || manifest.get(path) != Some(version) {
                    return Err(CHANGED.into());
                }
            }
        }
        Some(remote)
    } else {
        None
    };
    for (id, path, version) in operations {
        if let Some(path) = path {
            let remote = remote.as_ref().ok_or(DENIED)?;
            // 先保存可恢复的副本，再按原版本删除。上传期间有新编辑时保留原件。
            let text = String::from_utf8(remote.fetch(&path, &version).await?).map_err(|_| INVALID)?;
            let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH)
                .map_err(|_| INVALID)?.as_millis() as i64;
            let trash = media::synced_trash(&path, &text, now);
            let mut dir = String::new();
            for piece in trash.rsplit_once('/').ok_or(INVALID)?.0.split('/') {
                dir.push_str(piece);
                dir.push('/');
                let response = remote.file(Method::from_bytes(b"MKCOL").unwrap(), &dir)?
                    .header("If-None-Match", "*").send().await.map_err(|_| NETWORK)?;
                if !matches!(response.status().as_u16(), 201 | 405) {
                    return Err("暂时无法写入回收站，原记录已保留。".into());
                }
            }
            let body = media::rebase(&text, &trash);
            remote.put(&trash, body.into_bytes(), None).await?;
            if let Some(id) = &id {
                local(db, |s| check_local(s, id, &version)).map_err(|_| CHANGED)?;
            }
            let request = remote.file(Method::DELETE, &path)?
                .header("If-Match", format!("\"{version}\""));
            send(request).await.map_err(|_| PARTIAL)?;
        }
        if let Some(id) = id {
            local(db, |s| erase(s, &id, &version)).map_err(|_| PARTIAL)?;
        }
    }
    if personal {
        remote
            .ok_or(DENIED)?
            .project_rules(&data)
            .await
            .map_err(|_| PARTIAL)?;
    }
    Ok(json!({"ok":true}))
}
