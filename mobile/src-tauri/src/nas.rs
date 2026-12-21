// 只同步已绑定的个人库。NAS 的相对路径留在映射表里，永不作为本机路径。
// 主应用的收件和修改在同一把短锁下进行，任何网络等待都不持锁。
pub mod projects;
use crate::{
    media,
    nas_wire::{client, endpoint, is_device, plan, valid_service, Plan},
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
const NETWORK: &str = "未能连接知识库，请检查网络、地址和服务器证书";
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
}
impl Profile {
    pub fn scope(&self) -> String {
        digest(format!(
            "{}\0{}\0{}\0personal",
            self.address, self.ca, self.account
        ))
    }
    pub fn remote(&self) -> Result<Remote> {
        if !valid_service(&self.address, &self.ca) || !is_device(&self.id) || self.token.len() != 32 {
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
        register: bool,
    ) -> Result<Self> {
        if !valid_service(address, ca) {
            return Err(NETWORK.into());
        }
        let res = crate::nas_wire::sign_in(&client(ca)?, address, account, password, "MagpieClip iPhone", register).await?;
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
        let limit = 32 * 1024 * 1024;
        let request = self.client.post(self.url.join("/v1/reports").map_err(|_|INVALID)?)
            .basic_auth(&self.id, Some(&self.token)).json(&data);
        serde_json::from_slice(&read(send(request).await?, limit).await?).map_err(|_|INVALID.into())
    }
    // 项目规则沿用电脑端的普通文件同步。只允许访问固定的个人库文件。
    pub async fn project_rules(&self, data: &serde_json::Value) -> Result<serde_json::Value> {
        const PATH: &str = ".magpieclip-research/schema.md";
        if data["action"] == "readProjects" {
            let response = self.file(Method::GET, PATH)?.send().await.map_err(|_| NETWORK)?;
            return match response.status().as_u16() {
                404 => Ok(serde_json::Value::Null),
                401 | 403 => Err(DENIED.into()),
                200 => {
                    let bytes = read(response, LIMIT).await?;
                    let version = digest(&bytes);
                    let raw = String::from_utf8(bytes).map_err(|_| INVALID)?;
                    Ok(serde_json::json!({"raw":raw,"version":version}))
                }
                _ => Err("暂时无法读取个人库的项目列表".into()),
            };
        }
        let raw = data["raw"].as_str().filter(|s| !s.is_empty() && s.len() <= LIMIT).ok_or(INVALID)?;
        let version = data["version"].as_str();
        if version.is_none() {
            let result = self.file(Method::from_bytes(b"MKCOL").unwrap(), ".magpieclip-research/")?
                .header("If-None-Match", "*").send().await.map_err(|_| NETWORK)?;
            if !matches!(result.status().as_u16(), 201 | 405) {
                return Err("无法创建项目目录，请检查个人库的写入权限".into());
            }
        }
        self.put(PATH, raw.as_bytes().to_vec(), version).await?;
        Ok(serde_json::Value::Null)
    }
    // 在线预览只允许当前个人库里的内容寻址图片。与同步共用摘要校验，不写入本机库。
    pub async fn photo(&self, name: &str) -> Result<Vec<u8>> {
        if !media::valid_name(name) || media::is_audio(name) {
            return Err(INVALID.into());
        }
        let bytes = self.fetch(&format!("attachments/{name}"), &name[..64]).await?;
        if bytes.len() > media::MAX_IMAGE || !(bytes.starts_with(b"\x89PNG\r\n\x1a\n")
            || bytes.starts_with(&[255, 216, 255])) {
            return Err(INVALID.into());
        }
        Ok(bytes)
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
// 旧版电脑摘录没有 magpieId。只在本机索引生成稳定编号，不改写原文或触发上传。
// 排除普通 Markdown 和带损坏编号的记录。
pub(crate) fn document_id(path: &str, raw: &str) -> Option<String> {
    if let Some(id) = identity(raw) {
        return Some(id);
    }
    let (header, body) = raw.strip_prefix("---\n")?.split_once("\n---\n")?;
    if header.lines().any(|line| line.trim_start().starts_with("magpieId:"))
        || !body.lines().any(|line| line == "## 摘录")
    {
        return None;
    }
    field(raw, "app: ")?;
    let created = field(raw, "created: ")?;
    chrono::DateTime::parse_from_rfc3339(&created).ok()?;
    Some(digest(format!("legacy-clip\0{path}\0{created}"))[..32].to_owned())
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
    pub scope: String,
    pub revision: Option<String>,
    pub address: String,
    pub account: String,
    pub pending: i64,
    pub conflicts: Vec<(String, String, bool)>,
    pub unbound: i64,
    pub previous: i64,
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
            st.scope = scope.clone();
            st.address = p.address.clone();
            st.account = p.account.clone();
            st.previous = s.db.query_row(
                "SELECT count(*) FROM replicas WHERE scope<>?1 AND length(scope)=64
                 AND dirty=0 AND base IS NOT NULL AND conflict IS NULL",
                [&scope],
                |r| r.get(0),
            )?;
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
        let Some(id) = document_id(path, &text) else {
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
                    let duplicate = if let Some(key) = field(&original, "magpieId: ") {
                        original.replacen(
                            &format!("magpieId: \"{key}\""),
                            &format!("magpieId: \"{new_id}\""),
                            1,
                        )
                    } else {
                        original.replacen("---\n", &format!("---\nmagpieId: \"{new_id}\"\n"), 1)
                    };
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
async fn manifest(remote: &Remote) -> Result<(BTreeMap<String, String>, bool)> {
    let res = send(remote.api("/v1/changes?after=-1")).await?;
    let audio_supported = res
        .headers()
        .get("x-magpie-audio")
        .is_some_and(|v| v == "1");
    #[derive(Deserialize)]
    struct Manifest {
        changes: BTreeMap<String, String>,
    }
    let manifest = serde_json::from_slice::<Manifest>(&read(res, 8 * 1024 * 1024).await?)
        .map_err(|_| INVALID)?
        .changes;
    Ok((manifest, audio_supported))
}

// 换地址后，只有用户明确确认才恢复绑定。核对原同步版本、当前服务器和本机正文，
// 不把改过、存在冲突、仅保留在本机或路径已被其他记录占用的内容交给新连接。
fn relink_matching(db: &Db, scope: &str, files: &BTreeMap<String, String>) -> Result<usize> {
    local(db, |s| {
        let tx = s.db.unchecked_transaction()?;
        let mut count = 0;
        {
            let mut q = tx.prepare(
                "SELECT id,path,base FROM replicas WHERE scope<>?1 AND length(scope)=64
                 AND dirty=0 AND base IS NOT NULL AND conflict IS NULL",
            )?;
            let rows = q.query_map([scope], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?, row.get::<_, String>(2)?))
            })?.collect::<rusqlite::Result<Vec<_>>>()?;
            for (id, path, base) in rows {
                if files.get(&path) != Some(&base) || digest(raw(s, &id)?) != base {
                    continue;
                }
                count += tx.execute("UPDATE OR IGNORE replicas SET scope=?1 WHERE id=?2", params![scope,id])?;
            }
        }
        tx.commit()?;
        Ok(count)
    })
}

pub async fn relink(db: &Db, p: &Profile, expected: Option<&str>) -> Result<bool> {
    let scope = p.scope();
    if expected != Some(scope.as_str()) {
        return Err("个人库已切换，请重新确认。".into());
    }
    let (files, _) = manifest(&p.remote()?).await?;
    if relink_matching(db, &scope, &files)? == 0 {
        return Err("当前个人库里没有版本一致的旧记录，已保留本机内容。".into());
    }
    Ok(true)
}

pub async fn synchronize(db: &Db, p: &Profile, resolve: Option<&str>) -> Result<bool> {
    let remote = p.remote()?;
    let (mut manifest, audio_supported) = manifest(&remote).await?;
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
        // 只有已同步、未改动的副本可跟随明确的回收站操作。缺少原件本身仍按冲突处理。
        if nas.is_none() && !row.dirty && row.conflict.is_none() && row.base.as_ref() == Some(&current) {
            let body = media::rebase(&text, &format!(".magpieclip-trash/{}", row.path));
            let hash = digest(&body);
            if let Some((file, _)) = manifest.iter().find(|(file, v)| {
                **v == hash && media::matches_trash(file, &row.path, &hash)
            }) {
                if remote.fetch(file, &hash).await? == body.as_bytes()
                    && remote.file(Method::HEAD, &row.path)?.send().await.map_err(|_| NETWORK)?.status().as_u16() == 404
                {
                    local(db, |s| projects::erase(s, &row.id, &current))?;
                    changed = true;
                    continue;
                }
            }
        }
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
    fn batch_delete_preflights_all_records_and_allows_retrying_only_remaining_items() {
        let tmp = tempfile::tempdir().unwrap();
        let db = Mutex::new(Store::open(tmp.path().to_owned(), None).unwrap());
        let mut selected = vec![];
        let ids = ["1".repeat(32), "2".repeat(32), "3".repeat(32)];
        for (n, id) in ids.iter().enumerate() {
            let text = format!("---\ncreated: \"2026-12-19T00:00:00Z\"\n---\n\n正文 {n}");
            local(&db, |s| insert(s, id, &text, &[])).unwrap();
            selected.push(serde_json::json!({
                "name": format!("local:{id}.md"), "version": digest(&text)
            }));
        }
        let request = serde_json::json!({
            "action": "deleteRecords", "expectedScope": "", "records": &selected[..2]
        });
        let rt = tokio::runtime::Runtime::new().unwrap();
        let delete = |data| rt.block_on(projects::run(&db, None, "iphone-local", data));
        let snapshot = || local(&db, |s| s.page(0)).unwrap();
        let before = snapshot();
        let mut stale = request.clone();
        stale["records"][1]["version"] = digest("旧版").into();
        let mut duplicate = request.clone();
        duplicate["records"][1] = selected[0].clone();
        let mut switched = request.clone();
        switched["expectedScope"] = digest("原来的个人库").into();
        for invalid in [stale, duplicate, switched] {
            assert!(delete(invalid).is_err());
            assert_eq!(snapshot(), before);
        }

        // 模拟完成第一条后本机写入中断。重试只提交重新读取到的剩余项。
        local(&db, |s| {
            s.db.execute_batch(&format!(
                "CREATE TEMP TRIGGER fail_second BEFORE DELETE ON records
                 WHEN old.id='{}' BEGIN SELECT RAISE(ABORT, 'test'); END;",
                ids[1]
            ))?;
            Ok(())
        })
        .unwrap();
        assert!(delete(request).unwrap_err().contains("删除未完成"));
        let remaining = snapshot();
        assert_eq!(remaining, before[..2]);
        assert!(!tmp.path().join(format!("library/{}.md", ids[0])).exists());
        local(&db, |s| {
            s.db.execute_batch("DROP TRIGGER fail_second")?;
            Ok(())
        })
        .unwrap();
        let retry = serde_json::json!({
            "action": "deleteRecords", "expectedScope": "", "records": [selected[1]]
        });
        delete(retry).unwrap();
        assert_eq!(snapshot(), before[..1]);
    }

    #[test]
    fn relink_only_identical_clean_copies() {
        let tmp = tempfile::tempdir().unwrap();
        let store = Store::open(tmp.path().to_owned(), None).unwrap();
        let old = "a".repeat(64);
        let new = "b".repeat(64);
        fs::create_dir_all(tmp.path().join("library")).unwrap();
        let mut files = BTreeMap::new();
        for n in 0..7 {
            let id = format!("{n:032x}");
            let path = format!("clip-{id}.md");
            let text = format!("note {n}");
            let base = digest(&text);
            let scope = if n == 5 { format!("local:{old}") } else { old.clone() };
            fs::write(tmp.path().join(format!("library/{id}.md")), &text).unwrap();
            store.db.execute("INSERT INTO replicas(id,scope,path,base,dirty,conflict) VALUES(?1,?2,?3,?4,?5,?6)",
                params![id, scope, path, base, n == 1, (n == 2).then_some("conflict")]).unwrap();
            if n != 3 {
                files.insert(path, if n == 4 { digest("changed") } else { base });
            }
            if n == 6 { fs::write(tmp.path().join(format!("library/{id}.md")), "edit").unwrap(); }
        }
        let db = Mutex::new(store);
        assert_eq!(relink_matching(&db, &new, &files).unwrap(), 1);
        assert_eq!(rows(&db, &new).unwrap()[0].id, format!("{:032x}",0));
        assert_eq!(relink_matching(&db, &new, &files).unwrap(), 0);
    }

    #[test]
    #[ignore = "使用 MAGPIE_TEST_GATEWAY_SOCKET 指定专用网关的内网地址和端口"]
    fn live_gateway() {
        tokio::runtime::Runtime::new().unwrap().block_on(crate::nas_wire::check_gateway());
    }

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
            assert!(crate::nas_wire::lookup(get("address")).await.is_err(),
                "不能自动信任未确认的自签发证书");
            let (address, ca, password) = (get("address"), get("ca"), get("password"));
            let pin = crate::nas_wire::fingerprint(ca).unwrap();
            assert!(crate::nas_wire::registration_status(address, ca, &pin).await.unwrap());
            let fresh = Profile::login(address, ca, "friend", password, true).await.unwrap();
            let second = Profile::login(address, ca, "friend", password, false).await.unwrap();
            assert_eq!(fresh.scope(), second.scope());
            assert_ne!(fresh.id, second.id);
            fresh.remote().unwrap().logout().await.unwrap();
            second.remote().unwrap().logout().await.unwrap();
            let p = Profile::login(get("address"), get("ca"), "owner", get("password"), false)
                .await
                .unwrap();
            let peer = Profile::login(get("address"), get("ca"), "owner", get("password"), false)
                .await
                .unwrap()
                .remote()
                .unwrap();
            let online=peer.reports(serde_json::json!({"action":"schedule","op":"beat","session":"iOS","role":"phone","ready":false})).await.unwrap();
            assert_eq!(online["online"][0]["role"],"phone");
            {
                let read_projects = serde_json::json!({"action":"readProjects"});
                assert!(peer.project_rules(&read_projects).await.unwrap().is_null());
                let raw = "# 课题规则\n\n~~~json\n{\"format\":1,\"topics\":[],\"assign\":{}}\n~~~\n";
                let add = serde_json::json!({"action":"writeProjects","raw":raw});
                peer.project_rules(&add).await.unwrap();
                let file = peer.project_rules(&read_projects).await.unwrap();
                assert_eq!(file["raw"],raw);
                let edit = serde_json::json!({"action":"writeProjects","raw":raw.replace("课题","项目"),"version":file["version"]});
                peer.project_rules(&edit).await.unwrap();
                assert!(peer.project_rules(&edit).await.is_err());
            }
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
            // 模拟同一份记录来自旧地址，确认只能恢复到用户刚刚核对的连接。
            let old = digest("previous address");
            local(&db, |s| {
                s.db.execute("UPDATE replicas SET scope=?1 WHERE id=?2", params![old, pcid])?;
                Ok(())
            }).unwrap();
            assert_eq!(status(&db, Some(&p)).unwrap().previous, 1);
            assert!(relink(&db, &p, Some(&old)).await.is_err());
            assert!(relink(&db, &p, Some(&p.scope())).await.unwrap());
            assert_eq!(status(&db, Some(&p)).unwrap().previous, 0);
            assert_eq!(peer.revision().await.unwrap(), revision);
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
            let online=serde_json::json!({"action":"sources","feed":true});
            let listing=projects::run(&second,Some(&p),&p.scope(),online.clone()).await.unwrap();
            assert_eq!(listing["rows"].as_array().unwrap().len(),2);
            assert!(listing["rows"].as_array().unwrap().iter().any(|r|r["raw"]==note));
            assert!(projects::run(&second,Some(&p),"other",online.clone()).await.is_err());
            assert_eq!(peer.photo(&pic).await.unwrap(),image);
            assert!(peer.photo(&audio).await.is_err());
            assert!(peer.photo(&format!("../{pic}")).await.is_err());
            assert!(local(&second, |s|s.attachment(&pic)).is_err());
            assert!(!local(&second, |s|s.submitted(id)).unwrap());
            assert!(synchronize(&second, &p, None).await.unwrap());
            assert_eq!(projects::run(&second,Some(&p),&p.scope(),online).await.unwrap()["rows"].as_array().unwrap().len(),0);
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
            // 只在临时库测试项目删除。旧版本、路径越界和账号切换都不能误删原文。
            let sources = serde_json::json!({"action":"sources","offset":0});
            let page = projects::run(&db,Some(&p),&p.scope(),sources.clone()).await.unwrap();
            let candidate = page["rows"].as_array().unwrap().iter()
                .find(|r|r["raw"].as_str().unwrap().contains("电脑原文")).unwrap();
            let schema = peer.project_rules(&serde_json::json!({"action":"readProjects"})).await.unwrap();
            let mut deletion = serde_json::json!({"action":"deleteRecords","manifest":page["manifest"],
                "version":schema["version"],"raw":schema["raw"],
                "records":[{"name":candidate["name"],"version":candidate["version"]}]});
            assert!(projects::run(&db,Some(&p),"wrong",deletion.clone()).await.is_err());
            let mut forged=deletion.clone();
            forged["records"][0]["name"]="nas:../unsafe.md".into();
            assert!(projects::run(&db,Some(&p),&p.scope(),forged).await.is_err());
            let mut stale=deletion.clone();
            stale["records"][0]["version"]="0".repeat(64).into();
            assert!(projects::run(&db,Some(&p),&p.scope(),stale).await.is_err());
            assert!(local(&db,|s|s.submitted(&pcid)).unwrap());
            projects::run(&db,Some(&p),&p.scope(),deletion.take()).await.unwrap();
            assert!(!local(&db,|s|s.submitted(&pcid)).unwrap());
            assert!(local(&db,|s|raw(s,&pcid)).is_err());
            synchronize(&db,&p,None).await.unwrap();
            assert!(!local(&db,|s|s.submitted(&pcid)).unwrap());
            let remove_local=serde_json::json!({"action":"deleteRecords",
                "records":[{"name":format!("local:{id}.md"),"version":digest(&other)}]});
            projects::run(&db,Some(&p),"iphone-local",remove_local).await.unwrap();
            assert!(!local(&db,|s|s.submitted(id)).unwrap());
            // 旧桌面版没有 magpieId。已登录手机升级后，首次同步应下载原文和附件，
            // 不改远端，之后两端编辑继续沿用同一个文件。
            let legacy = format!("---\ntitle: \"旧摘录\"\napp: \"\"\ncreated: \"{created}\"\n---\n\n## 摘录\n\n旧正文\n\n![MagpieClip](attachments/{pic})\n");
            let legacy_path = "20261218-101106-304-legacy.md";
            let legacy_id = document_id(legacy_path, &legacy).unwrap();
            assert!(document_id(legacy_path, &legacy.replace("app:", "magpieId: \"bad\"\napp:")).is_none());
            assert!(document_id(legacy_path, &legacy.replace("## 摘录", "其他文档")).is_none());
            peer.put(legacy_path, legacy.clone().into_bytes(), None).await.unwrap();
            let before = peer.revision().await.unwrap();
            let offline = Mutex::new(Store::open(tmp.path().join("legacy"), None).unwrap());
            bind(&offline, Some(&p), false).unwrap();
            assert!(synchronize(&offline, &p, None).await.unwrap());
            assert!(!synchronize(&offline, &p, None).await.unwrap());
            assert_eq!(peer.revision().await.unwrap(), before);
            assert_eq!(local(&offline, |s| raw(s, &legacy_id)).unwrap(), legacy);
            assert_eq!(local(&offline, |s| s.attachment(&pic)).unwrap(), image);
            let edit = legacy.replace("旧正文", "手机编辑");
            local(&offline, |s| s.update(&legacy_id, &digest(&legacy), &edit)).unwrap();
            synchronize(&offline, &p, None).await.unwrap();
            assert_eq!(peer.fetch(legacy_path, &digest(&edit)).await.unwrap(), edit.as_bytes());
            let pc_edit = edit.replace("手机编辑", "电脑编辑");
            peer.put(legacy_path, pc_edit.clone().into_bytes(), Some(&digest(&edit))).await.unwrap();
            let companion = "20261218-101107-304-companion.md";
            let second_text = pc_edit.replace("电脑编辑", "同批另一条");
            let second_id = document_id(companion, &second_text).unwrap();
            peer.put(companion, second_text.clone().into_bytes(), None).await.unwrap();
            synchronize(&offline, &p, None).await.unwrap();
            assert_eq!(local(&offline, |s| raw(s, &legacy_id)).unwrap(), pc_edit);
            // 一个设备明确删除，其他已同步设备跟随。另一台离线编辑过的设备保留冲突。
            synchronize(&db, &p, None).await.unwrap();
            let concurrent = Mutex::new(Store::open(tmp.path().join("edited-offline"), None).unwrap());
            bind(&concurrent, Some(&p), false).unwrap();
            synchronize(&concurrent, &p, None).await.unwrap();
            let my_edit = pc_edit.replace("电脑编辑", "另存补记");
            local(&concurrent, |s| s.update(&legacy_id, &digest(&pc_edit), &my_edit)).unwrap();
            let mut request = serde_json::json!({"action":"deleteRecords","expectedScope":p.scope(),
                "records":[{"name":format!("local:{legacy_id}.md"),"version":digest(&pc_edit)},
                           {"name":format!("local:{second_id}.md"),"version":digest(&second_text)}]});
            // 第二条只在 NAS 改过，第一条也不能先被移入回收站。
            let revised = second_text.replace("同批另一条", "电脑刚修改");
            peer.put(companion, revised.clone().into_bytes(), Some(&digest(&second_text))).await.unwrap();
            let revision = peer.revision().await.unwrap();
            assert!(projects::run(&offline,Some(&p),"iphone-local",request.clone()).await.is_err());
            assert_eq!(peer.revision().await.unwrap(), revision);
            assert_eq!(local(&offline, |s| raw(s, &legacy_id)).unwrap(), pc_edit);
            synchronize(&offline, &p, None).await.unwrap();
            synchronize(&db, &p, None).await.unwrap();
            request["records"][1]["version"] = digest(&revised).into();
            projects::run(&offline,Some(&p),"iphone-local",request).await.unwrap();
            assert!(!local(&offline, |s| s.submitted(&second_id)).unwrap());
            synchronize(&db, &p, None).await.unwrap();
            assert!(!local(&db, |s| s.submitted(&legacy_id)).unwrap());
            assert!(!local(&db, |s| s.submitted(&second_id)).unwrap());
            assert_eq!(local(&db, |s| s.attachment(&pic)).unwrap(), image);
            synchronize(&concurrent, &p, None).await.unwrap();
            assert_eq!(local(&concurrent, |s| raw(s, &legacy_id)).unwrap(), my_edit);
            assert!(status(&concurrent, Some(&p)).unwrap().conflicts.iter().any(|c| c.0 == legacy_id));
            // 凭据被撤销后暂停上传，本机版本和待同步状态仍应保留。
            p.remote().unwrap().logout().await.unwrap();
            // 本机新增的条目排在前面，仍须等待后面已同步记录的远端检查。
            let fresh_id = "f".repeat(32);
            let fresh_text = format!("---\ncreated: \"{created}\"\n---\n\n只在手机");
            local(&second, |s| insert(s, &fresh_id, &fresh_text, &[])).unwrap();
            let mixed = serde_json::json!({"action":"deleteRecords","expectedScope":p.scope(),
                "records":[{"name":format!("local:{fresh_id}.md"),"version":digest(&fresh_text)},
                           {"name":format!("local:{id}.md"),"version":digest(&note)}]});
            assert_eq!(projects::run(&second,Some(&p),"iphone-local",mixed).await.unwrap_err(),DENIED);
            assert_eq!(local(&second, |s| raw(s, &fresh_id)).unwrap(), fresh_text);
            let updated = note.replace("手机口述", "离线补记");
            local(&second, |s| s.update(id, &digest(&note), &updated)).unwrap();
            assert_eq!(synchronize(&second, &p, None).await.unwrap_err(), DENIED);
            assert_eq!(status(&second, Some(&p)).unwrap().pending, 2);
            assert_eq!(local(&second, |s| raw(s, id)).unwrap(), updated);
            bind(&db, None, false).unwrap();
            peer.logout().await.unwrap();
        };
        tokio::runtime::Runtime::new().unwrap().block_on(roundtrip);
        drop(child.stdin.take());
        child.wait().unwrap();
    }
}
