// 只同步已绑定的个人库。NAS 的相对路径留在映射表里，永不作为本机路径。
// 主应用的收件和修改在同一把短锁下进行，任何网络等待都不持锁。
use crate::{
    media,
    nas_wire::{client, endpoint, is_device, plan, server_ip, Plan},
    store::{self, Store},
};
use reqwest::{Client, Method, RequestBuilder, Url};
use rusqlite::params;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    sync::Mutex,
};

type Result<T> = std::result::Result<T, String>;
const LOCAL: &str = "无法更新本机记录，请检查可用空间后重试";
const NETWORK: &str = "未能连接 NAS，请检查局域网权限、网络和服务器证书";
const DENIED: &str = "设备已失效或权限不足，请断开后重新登录";
const INVALID: &str = "资料格式或版本不一致，已保留本机内容";
const LIMIT: usize = 4 * 1024 * 1024;
fn digest(data: impl AsRef<[u8]>) -> String {
    format!("{:x}", Sha256::digest(data))
}

#[derive(Serialize, Deserialize)]
pub struct Profile {
    pub address: String,
    pub account: String,
    ca: String,
    id: String,
    token: String,
    #[serde(default)]
    pub pull: bool,
}
impl Profile {
    pub fn scope(&self) -> String {
        digest(format!(
            "{}\0{}\0{}\0personal",
            self.address, self.ca, self.account
        ))
    }
    pub fn remote(&self) -> Result<Remote> {
        if server_ip(&self.address).is_none() || !is_device(&self.id) || self.token.len() != 32 {
            return Err(DENIED.into());
        }
        Ok(Remote {
            client: client(&self.ca)?,
            url: endpoint(&self.address)?,
            id: self.id.clone(),
            token: self.token.clone(),
        })
    }
    pub async fn login(
        address: &str,
        ca: &str,
        account: &str,
        password: &str,
        pull: bool,
    ) -> Result<Self> {
        if server_ip(address).is_none() {
            return Err(NETWORK.into());
        }
        let res=client(ca)?.post(endpoint(address)?.join("/v1/login").unwrap())
    .json(&serde_json::json!({"user":account,"password":password,"label":"MagpieClip iPhone"}))
    .send().await.map_err(|_|NETWORK)?;
        match res.status().as_u16() {
            201 => {}
            401 | 403 => {
                return Err(
                    "请核对账号 ID 和密码。库主的账号 ID 是 owner，首次使用需在电脑上设置密码。"
                        .into(),
                )
            }
            429 => return Err("尝试过多，请稍后再试".into()),
            _ => return Err("未能登录，请核对账号和服务版本".into()),
        }
        #[derive(Deserialize)]
        struct Device {
            id: String,
            token: String,
            user: User,
        }
        #[derive(Deserialize)]
        struct User {
            id: String,
        }
        let d: Device = serde_json::from_slice(&read(res, 16384).await?).map_err(|_| INVALID)?;
        if d.user.id != account {
            return Err(DENIED.into());
        }
        let profile = Profile {
            address: address.into(),
            ca: ca.into(),
            account: account.into(),
            id: d.id,
            token: d.token,
            pull,
        };
        let remote = profile.remote()?;
        if let Err(e) = remote.check(account).await {
            let _ = remote.logout().await;
            return Err(e);
        }
        Ok(profile)
    }
}
pub struct Remote {
    client: Client,
    url: Url,
    id: String,
    token: String,
}
async fn read(mut res: reqwest::Response, limit: usize) -> Result<Vec<u8>> {
    let mut out = vec![];
    while let Some(data) = res.chunk().await.map_err(|_| NETWORK)? {
        if out.len() + data.len() > limit {
            return Err("资料太大，无法在手机打开".into());
        }
        out.extend_from_slice(&data);
    }
    Ok(out)
}
async fn send(r: RequestBuilder) -> Result<reqwest::Response> {
    let res = r.send().await.map_err(|_| NETWORK)?;
    match res.status().as_u16() {
        401 | 403 => Err(DENIED.into()),
        409 | 412 => Err("两端资料有变化，请重新同步".into()),
        200..=299 => Ok(res),
        _ => Err(format!(
            "NAS 未完成同步（{}），请稍后重试",
            res.status().as_u16()
        )),
    }
}
impl Remote {
    fn api(&self, path: &str) -> RequestBuilder {
        self.client
            .get(self.url.join(path).unwrap())
            .basic_auth(&self.id, Some(&self.token))
    }
    fn file(&self, method: Method, path: &str) -> Result<RequestBuilder> {
        let mut url = self.url.clone();
        {
            let mut segments = url.path_segments_mut().map_err(|_| INVALID)?;
            segments.pop_if_empty();
            for piece in path.split('/') {
                if piece == "." || piece == ".." || piece.contains('\\') {
                    return Err(INVALID.into());
                }
                segments.push(piece);
            }
        }
        Ok(self
            .client
            .request(method, url)
            .basic_auth(&self.id, Some(&self.token)))
    }
    async fn json(&self, path: &str) -> Result<serde_json::Value> {
        serde_json::from_slice(&read(send(self.api(path)).await?, 8 * 1024 * 1024).await?)
            .map_err(|_| INVALID.into())
    }
    pub async fn reports(&self, data: serde_json::Value) -> Result<serde_json::Value> {
        let request = self.client.post(self.url.join("/v1/reports").map_err(|_|INVALID)?)
            .basic_auth(&self.id, Some(&self.token)).json(&data);
        serde_json::from_slice(&read(send(request).await?, 393216).await?).map_err(|_|INVALID.into())
    }
    pub async fn revision(&self) -> Result<String> {
        self.json("/v1/sync-revision").await?["revision"]
            .as_str()
            .map(String::from)
            .ok_or_else(|| INVALID.into())
    }
    async fn check(&self, account: &str) -> Result<()> {
        let data = self.json("/v1/libraries").await?;
        if data["user"]["id"] != account
            || !data["libraries"].as_array().is_some_and(|a| {
                a.iter().any(|l| {
                    l["id"] == "personal" && l["kind"] == "private" && l["readonly"] == false
                })
            })
        {
            return Err(DENIED.into());
        }
        Ok(())
    }
    pub async fn logout(&self) -> Result<()> {
        let res = self
            .client
            .post(self.url.join("/v1/logout").unwrap())
            .basic_auth(&self.id, Some(&self.token))
            .json(&serde_json::json!({}))
            .send()
            .await
            .map_err(|_| NETWORK)?;
        match res.status().as_u16() {
            204 | 401 => Ok(()),
            _ => Err("设备注销失败，请到电脑上撤销此设备".into()),
        }
    }
    async fn fetch(&self, path: &str, version: &str) -> Result<Vec<u8>> {
        let data = read(
            send(self.file(Method::GET, path)?).await?,
            if media::is_audio(path) {
                media::MAX_AUDIO
            } else {
                LIMIT
            },
        )
        .await?;
        if digest(&data) != version {
            return Err(INVALID.into());
        }
        Ok(data)
    }
    async fn mkdir(&self) -> Result<()> {
        let res = self
            .file(Method::from_bytes(b"MKCOL").unwrap(), "attachments/")?
            .header("If-None-Match", "*")
            .send()
            .await
            .map_err(|_| NETWORK)?;
        match res.status().as_u16() {
            201 | 405 => Ok(()),
            401 | 403 => Err(DENIED.into()),
            _ => Err("无法保存附件，请检查 NAS 权限".into()),
        }
    }
    async fn put(&self, path: &str, bytes: Vec<u8>, before: Option<&str>) -> Result<()> {
        let hash = digest(&bytes);
        // 每次条件写使用独立编号，超时后先重新检查远端清单。
        let op = uuid::Uuid::new_v4().simple().to_string();
        let req = self
            .file(Method::PUT, path)?
            .header("X-Magpie-Operation", op)
            .body(bytes);
        send(match before {
            Some(tag) => req.header("If-Match", format!("\"{tag}\"")),
            None => req.header("If-None-Match", "*"),
        })
        .await?;
        let check = send(self.file(Method::HEAD, path)?).await?;
        if check.headers().get("etag").and_then(|t| t.to_str().ok()) != Some(&format!("\"{hash}\""))
        {
            return Err(INVALID.into());
        }
        Ok(())
    }
}
fn field(raw: &str, key: &str) -> Option<String> {
    let header = raw.strip_prefix("---\n")?.split_once("\n---")?.0;
    let line = header.lines().find_map(|l| l.strip_prefix(key))?;
    serde_json::from_str(line).ok()
}
pub fn identity(raw: &str) -> Option<String> {
    Some(
        uuid::Uuid::parse_str(&field(raw, "magpieId: ")?)
            .ok()?
            .simple()
            .to_string(),
    )
}
pub(crate) fn attachments(raw: &str) -> Result<Vec<String>> {
    let mut files = Vec::new();
    let mut count = [0, 0];
    for line in raw.lines().rev().skip_while(|v| v.trim().is_empty()) {
        let Some(path) = media::reference(line) else {
            break;
        };
        let index = usize::from(media::is_audio(path));
        count[index] += 1;
        if count[index] > store::MAX_COUNT {
            return Err(INVALID.into());
        }
        files.push(path.strip_prefix("attachments/").ok_or(INVALID)?.to_owned());
    }
    files.reverse();
    Ok(files)
}

type Db = Mutex<Store>;
fn local<T>(db: &Db, work: impl FnOnce(&Store) -> store::Result<T>) -> Result<T> {
    let s = db.lock().map_err(|_| LOCAL)?;
    work(&s).map_err(|_| LOCAL.into())
}
fn raw(s: &Store, id: &str) -> store::Result<String> {
    if !store::valid_id(id) {
        return Err(LOCAL.into());
    }
    Ok(fs::read_to_string(s.root.join(format!("library/{id}.md")))?)
}
pub fn bind(db: &Db, profile: Option<&Profile>, include: bool) -> Result<()> {
    local(db, |s| {
        let tx = s.db.unchecked_transaction()?;
        tx.execute("DELETE FROM destination", [])?;
        if let Some(p) = profile {
            let scope = p.scope();
            tx.execute("INSERT INTO destination VALUES(1,?1)", [&scope])?;
            if include {
                tx.execute("INSERT OR IGNORE INTO replicas(id,scope,path) SELECT id,?1,'clip-'||id||'.md' FROM records",[scope])?;
            }
        }
        tx.commit()?;
        Ok(())
    })
}
#[derive(Serialize, Default)]
pub struct Status {
    pub address: String,
    pub account: String,
    pub pull: bool,
    pub pending: i64,
    pub conflicts: Vec<(String, String, bool)>,
    pub unbound: i64,
}
pub fn status(db: &Db, p: Option<&Profile>) -> Result<Status> {
    local(db, |s| {
        let mut st = Status {
            unbound: s.db.query_row(
                "SELECT count(*) FROM records LEFT JOIN replicas USING(id) WHERE scope IS NULL",
                [],
                |r| r.get(0),
            )?,
            ..Status::default()
        };
        if let Some(p) = p {
            let scope = p.scope();
            st.address = p.address.clone();
            st.account = p.account.clone();
            st.pull = p.pull;
            st.pending = s.db.query_row(
                "SELECT count(*) FROM replicas WHERE scope=?1 AND dirty=1 AND conflict IS NULL",
                [&scope],
                |r| r.get(0),
            )?;
            let mut q = s.db.prepare(
                "SELECT id,conflict FROM replicas WHERE scope=?1 AND conflict IS NOT NULL",
            )?;
            let mut rows = q.query([scope])?;
            while let Some(row) = rows.next()? {
                let id: String = row.get(0)?;
                let title = field(&raw(s, &id)?, "title: ").unwrap_or_else(|| id.clone());
                st.conflicts
                    .push((id, title, row.get::<_, String>(1)?.is_empty()));
            }
        }
        Ok(st)
    })
}
struct Row {
    id: String,
    path: String,
    base: Option<String>,
    dirty: bool,
    conflict: Option<String>,
}
fn rows(db: &Db, scope: &str) -> Result<Vec<Row>> {
    local(db, |s| {
        let mut q = s.db.prepare(
            "SELECT id,path,base,dirty,conflict FROM replicas WHERE scope=?1 ORDER BY dirty DESC",
        )?;
        let result = q
            .query_map([scope], |r| {
                Ok(Row {
                    id: r.get(0)?,
                    path: r.get(1)?,
                    base: r.get(2)?,
                    dirty: r.get(3)?,
                    conflict: r.get(4)?,
                })
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(result)
    })
}
fn ack(s: &Store, id: &str, path: &str, version: &str, dirty: bool) -> store::Result<()> {
    s.db.execute(
        "UPDATE replicas SET base=?1,path=?2,dirty=?3,conflict=NULL WHERE id=?4",
        params![version, path, dirty, id],
    )?;
    Ok(())
}
fn insert(s: &Store, id: &str, text: &str, files: &[String]) -> store::Result<()> {
    if !store::valid_id(id) || s.submitted(id)? {
        return Err(INVALID.into());
    }
    let created = chrono::DateTime::parse_from_rfc3339(&field(text, "created: ").ok_or(INVALID)?)?
        .timestamp_millis();
    store::publish(&s.root.join(format!("library/{id}.md")), text.as_bytes())?;
    s.db.execute(
        "INSERT INTO records(id,created,files) VALUES(?1,?2,?3)",
        params![id, created, serde_json::to_string(files)?],
    )?;
    Ok(())
}
impl Remote {
    async fn receive(&self, db: &Db, files: &[String]) -> Result<()> {
        for file in files {
            if local(db, |s| Ok(s.attachment(file).is_ok()))? {
                continue;
            }
            let data = self
                .fetch(&format!("attachments/{file}"), &file[..64])
                .await?;
            local(db, |s| {
                store::publish(&s.root.join("library/attachments").join(file), &data)
            })?;
        }
        Ok(())
    }
    async fn upload(
        &self,
        db: &Db,
        row: &Row,
        text: String,
        manifest: &mut BTreeMap<String, String>,
        audio_supported: bool,
    ) -> Result<()> {
        let files = attachments(&text)?;
        if !audio_supported && files.iter().any(|name| media::is_audio(name)) {
            return Err("录音已保存在手机，请更新 NAS 上的 MagpieClip 服务后重试同步".into());
        }
        for file in files {
            let path = format!("attachments/{file}");
            if let Some(hash) = manifest.get(&path) {
                if hash != &file[..64] {
                    return Err(INVALID.into());
                }
                continue;
            }
            let data = local(db, |s| s.attachment(&file))?;
            self.mkdir().await?;
            self.put(&path, data, None).await?;
            manifest.insert(path, file[..64].to_owned());
        }
        let version = digest(&text);
        self.put(&row.path, text.into_bytes(), row.base.as_deref())
            .await?;
        // 请求在途时仍可编辑。只确认实际发出的版本，后续编辑留在队列里。
        local(db, |s| {
            ack(
                s,
                &row.id,
                &row.path,
                &version,
                digest(raw(s, &row.id)?) != version,
            )
        })
    }
    async fn download(
        &self,
        db: &Db,
        path: &str,
        version: &str,
        prior: Option<(&str, &str, bool)>,
    ) -> Result<bool> {
        let text = String::from_utf8(self.fetch(path, version).await?).map_err(|_| INVALID)?;
        let Some(id) = identity(&text) else {
            return if prior.is_some() {
                Err(INVALID.into())
            } else {
                Ok(false)
            };
        };
        if let Some((expected, _, _)) = prior {
            if id != expected {
                return Err(INVALID.into());
            }
        } else if local(db, |s| s.submitted(&id))? {
            return Ok(false);
        }
        let files = attachments(&text)?;
        self.receive(db, &files).await?;
        local(db, |s| {
            if let Some((_, old, copy)) = prior {
                if copy {
                    let original = raw(s, &id)?;
                    if digest(&original) != old {
                        return Err(INVALID.into());
                    }
                    let new_id = uuid::Uuid::new_v4().simple().to_string();
                    let key = field(&original, "magpieId: ").ok_or(INVALID)?;
                    let duplicate = original.replacen(
                        &format!("magpieId: \"{key}\""),
                        &format!("magpieId: \"{new_id}\""),
                        1,
                    );
                    if identity(&duplicate).as_deref() != Some(new_id.as_str()) {
                        return Err(INVALID.into());
                    }
                    insert(s, &new_id, &duplicate, &attachments(&duplicate)?)?;
                }
                s.update(&id, old, &text)?;
                s.db.execute(
                    "UPDATE records SET files=?1 WHERE id=?2",
                    params![serde_json::to_string(&files)?, id],
                )?;
            } else {
                let tx = s.db.unchecked_transaction()?;
                insert(s, &id, &text, &files)?;
                ack(s, &id, path, version, false)?;
                tx.commit()?;
                return Ok(true);
            }
            ack(s, &id, path, version, false)?;
            Ok(true)
        })
    }
}
pub async fn synchronize(db: &Db, p: &Profile, resolve: Option<&str>) -> Result<bool> {
    let remote = p.remote()?;
    let res = send(remote.api("/v1/changes?after=-1")).await?;
    let audio_supported = res
        .headers()
        .get("x-magpie-audio")
        .is_some_and(|v| v == "1");
    #[derive(Deserialize)]
    struct Manifest {
        changes: BTreeMap<String, String>,
    }
    let mut manifest = serde_json::from_slice::<Manifest>(&read(res, 8 * 1024 * 1024).await?)
        .map_err(|_| INVALID)?
        .changes;
    let scope = p.scope();
    let mut seen = BTreeSet::new();
    let mut changed = false;
    let mut failure = None;
    for row in rows(db, &scope)? {
        seen.insert(row.path.clone());
        let nas = manifest.get(&row.path).cloned();
        if !row.dirty && row.conflict.is_none() && row.base == nas {
            continue;
        }
        let text = local(db, |s| raw(s, &row.id))?;
        let current = digest(&text);
        let result = match plan(row.base.as_deref(), Some(&current), nas.as_deref()) {
            Plan::Equal => local(db, |s| ack(s, &row.id, &row.path, &current, false)),
            Plan::Upload => {
                remote
                    .upload(db, &row, text, &mut manifest, audio_supported)
                    .await
            }
            Plan::Download => remote
                .download(
                    db,
                    &row.path,
                    nas.as_deref().unwrap(),
                    Some((&row.id, &current, false)),
                )
                .await
                .map(|_| changed = true),
            Plan::Conflict => {
                let conflict = nas.as_deref().unwrap_or_default();
                if resolve == Some(&row.id) && row.conflict.as_deref() == Some(conflict) {
                    if conflict.is_empty() {
                        // 另一端删除或移动时，默认保留本机副本，禁止自动重新发布。
                        local(db, |s| {
                            s.db.execute("UPDATE replicas SET scope='local:'||scope,dirty=0,conflict=NULL WHERE id=?1",[row.id])?;
                            Ok(())
                        })
                    } else {
                        remote
                            .download(db, &row.path, conflict, Some((&row.id, &current, true)))
                            .await
                            .map(|_| changed = true)
                    }
                } else {
                    local(db, |s| {
                        s.db.execute(
                            "UPDATE replicas SET conflict=?1 WHERE id=?2",
                            params![conflict, row.id],
                        )?;
                        Ok(())
                    })
                }
            }
        };
        if let Err(e) = result {
            if e == NETWORK || e == DENIED {
                return Err(e);
            }
            failure = Some(e)
        }
    }
    if p.pull {
        for (path, hash) in manifest {
            if !path.ends_with(".md")
                || seen.contains(&path)
                || path
                    .split('/')
                    .any(|part| part.starts_with(['.', '@', '#']) || part == "attachments")
            {
                continue;
            }
            match remote.download(db, &path, &hash, None).await {
                Ok(ok) => changed |= ok,
                Err(e) if e == NETWORK || e == DENIED => return Err(e),
                Err(e) => failure = Some(e),
            }
        }
    }
    if let Some(error) = failure {
        return Err(error);
    }
    Ok(changed)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        io::{BufRead, BufReader},
        process::{Command, Stdio},
    };
    #[test]
    #[ignore = "需要 Node 和 OpenSSL 3，使用临时 HTTPS 服务"]
    fn private_library_roundtrip() {
        let tmp = tempfile::tempdir().unwrap();
        let mut child = Command::new("node")
            .current_dir(concat!(env!("CARGO_MANIFEST_DIR"), "/../.."))
            .arg("tests/fixtures/mobile-nas.mjs")
            .arg(tmp.path().join("server"))
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        let line = BufReader::new(child.stdout.take().unwrap())
            .lines()
            .next()
            .unwrap()
            .unwrap();
        let v: serde_json::Value = serde_json::from_str(&line).unwrap();
        let get = |key: &str| v[key].as_str().unwrap();
        let roundtrip = async {
            let p = Profile::login(get("address"), get("ca"), "owner", get("password"), true)
                .await
                .unwrap();
            let peer = Profile::login(get("address"), get("ca"), "owner", get("password"), false)
                .await
                .unwrap()
                .remote()
                .unwrap();
            let revision = peer.revision().await.unwrap();
            let db = Mutex::new(Store::open(tmp.path().join("phone"), None).unwrap());
            let created = "2026-12-19T00:00:00Z";
            let id = "12345678901234567890123456789012";
            let image=base64::Engine::decode(&base64::engine::general_purpose::STANDARD,"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jR6UAAAAASUVORK5CYII=").unwrap();
            let pic = format!("{}.png", digest(&image));
            // 大于普通正文和图片上限，验证两端使用单独的音频限制。
            let recording = vec![77u8; 4 * 1024 * 1024 + 1];
            let audio = format!("{}.m4a", digest(&recording));
            let note=format!("---\nmagpieId: \"{id}\"\ncreated: \"{created}\"\napp: \"iPhone\"\n---\n\n手机口述\n\n[原始录音](attachments/{audio})\n![MagpieClip](attachments/{pic})\n");
            local(&db, |s| {
                store::publish(&s.root.join("library/attachments").join(&pic), &image)?;
                store::publish(&s.root.join("library/attachments").join(&audio), &recording)?;
                insert(s, id, &note, &[audio.clone(), pic.clone()])
            })
            .unwrap();
            bind(&db, Some(&p), false).unwrap();
            assert_eq!(status(&db, Some(&p)).unwrap().unbound, 1);
            assert!(synchronize(&db, &p, None).await.unwrap());
            let pcid = get("id").replace('-', "");
            assert!(local(&db, |s| raw(s, &pcid)).unwrap().contains("电脑原文"));
            bind(&db, Some(&p), true).unwrap();
            assert_eq!(status(&db, Some(&p)).unwrap().pending, 1);
            synchronize(&db, &p, None).await.unwrap();
            assert_ne!(revision, peer.revision().await.unwrap());
            let path = format!("clip-{id}.md");
            assert_eq!(
                peer.fetch(&path, &digest(&note)).await.unwrap(),
                note.as_bytes()
            );
            assert_eq!(
                peer.fetch(&format!("attachments/{pic}"), &digest(&image))
                    .await
                    .unwrap(),
                image
            );
            // 一台新手机从空库取回已上传的图片和正文。
            let second = Mutex::new(Store::open(tmp.path().join("second"), None).unwrap());
            bind(&second, Some(&p), false).unwrap();
            assert!(synchronize(&second, &p, None).await.unwrap());
            assert_eq!(local(&second, |s| s.attachment(&pic)).unwrap(), image);
            assert_eq!(
                digest(local(&second, |s| s.attachment(&audio)).unwrap()),
                digest(&recording)
            );
            assert_eq!(local(&second, |s| raw(s, id)).unwrap(), note);
            let edited = note.replace("手机口述", "电脑补充");
            peer.put(&path, edited.clone().into_bytes(), Some(&digest(&note)))
                .await
                .unwrap();
            synchronize(&db, &p, None).await.unwrap();
            assert_eq!(local(&db, |s| raw(s, id)).unwrap(), edited);
            local(&db, |s| s.update(id, &digest(&edited), &note)).unwrap();
            // 离线修改后关闭重开，仍然保留待上传状态。
            drop(db);
            let db = Mutex::new(Store::open(tmp.path().join("phone"), None).unwrap());
            assert_eq!(status(&db, Some(&p)).unwrap().pending, 1);
            let other = note.replace("手机口述", "电脑再改");
            peer.put(&path, other.clone().into_bytes(), Some(&digest(&edited)))
                .await
                .unwrap();
            synchronize(&db, &p, None).await.unwrap();
            assert_eq!(status(&db, Some(&p)).unwrap().conflicts.len(), 1);
            assert_eq!(local(&db, |s| raw(s, id)).unwrap(), note);
            synchronize(&db, &p, Some(id)).await.unwrap();
            synchronize(&db, &p, None).await.unwrap();
            assert_eq!(local(&db, |s| raw(s, id)).unwrap(), other);
            assert_eq!(rows(&db, &p.scope()).unwrap().len(), 3);
            assert_eq!(status(&db, Some(&p)).unwrap().pending, 0);
            // 远端删除需显式处理，手机不把旧文件重新发布，也不删除本地版本。
            send(
                peer.file(Method::DELETE, &path)
                    .unwrap()
                    .header("If-Match", format!("\"{}\"", digest(&other))),
            )
            .await
            .unwrap();
            synchronize(&db, &p, None).await.unwrap();
            assert!(status(&db, Some(&p)).unwrap().conflicts[0].2);
            synchronize(&db, &p, Some(id)).await.unwrap();
            assert_eq!(local(&db, |s| raw(s, id)).unwrap(), other);
            assert!(status(&db, Some(&p)).unwrap().conflicts.is_empty());
            assert!(peer.json("/v1/changes?after=-1").await.unwrap()["changes"]
                .get(&path)
                .is_none());
            // 凭据被撤销后暂停上传，本机版本和待同步状态仍应保留。
            p.remote().unwrap().logout().await.unwrap();
            let updated = note.replace("手机口述", "离线补记");
            local(&second, |s| s.update(id, &digest(&note), &updated)).unwrap();
            assert_eq!(synchronize(&second, &p, None).await.unwrap_err(), DENIED);
            assert_eq!(status(&second, Some(&p)).unwrap().pending, 1);
            assert_eq!(local(&second, |s| raw(s, id)).unwrap(), updated);
            bind(&db, None, false).unwrap();
            peer.logout().await.unwrap();
        };
        tokio::runtime::Runtime::new().unwrap().block_on(roundtrip);
        drop(child.stdin.take());
        child.wait().unwrap();
    }
}
