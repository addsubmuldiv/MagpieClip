//! 只有主应用写 SQLite 和正式库。扩展只发布完整目录。发生中断时，从清单
//! 重新生成附件和正文，最后提交索引。缺少收件清单不表示用户删除了资料。
use crate::media;
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
};

pub type Result<T> = std::result::Result<T, Box<dyn std::error::Error + Send + Sync>>;
const MAX_TEXT: usize = 1024 * 1024;
pub const MAX_IMAGE: usize = 40 * 1024 * 1024;
pub const MAX_COUNT: usize = 8;

#[derive(Deserialize, Serialize, Debug, Clone)]
pub struct Capture {
    pub id: String,
    pub created: String,
    pub body: String,
    pub source: String,
    pub note: String,
    pub title: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub tags: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub summary: String,
    #[serde(
        default,
        rename = "magpieOriginal",
        skip_serializing_if = "String::is_empty"
    )]
    pub original: String,
    #[serde(default, rename = "magpieProjects", skip_serializing_if = "Option::is_none")]
    pub projects: Option<Vec<String>>,
    pub count: usize,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub audio: Vec<String>,
}

#[derive(Serialize)]
pub struct Prepared {
    pub capture: Capture,
    pub files: Vec<String>,
}

#[derive(Serialize, Debug, PartialEq)]
pub struct LibraryUsage {
    records: i64,
    bytes: u64,
}

// 只统计资料文件，不解码图片或跟随链接。相同的附件被多条摘录引用时只计一次。
fn folder_bytes(dir: &Path) -> std::io::Result<u64> {
    let entries = match fs::read_dir(dir) {
        Ok(entries) => entries,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(0),
        Err(e) => return Err(e),
    };
    let mut size = 0;
    for entry in entries {
        let entry = entry?;
        let kind = entry.file_type()?;
        if kind.is_file() {
            size += entry.metadata()?.len();
        } else if kind.is_dir() {
            size += folder_bytes(&entry.path())?;
        }
    }
    Ok(size)
}

pub(crate) fn valid_id(id: &str) -> bool {
    id.len() == 32
        && id
            .bytes()
            .all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase())
}

fn check(c: &Capture) -> Result<()> {
    chrono::DateTime::parse_from_rfc3339(&c.created)?;
    if !valid_id(&c.id)
        || c.count > MAX_COUNT
        || c.audio.len() > MAX_COUNT
        || c.audio
            .iter()
            .any(|file| !media::valid_name(file) || !media::is_audio(file))
        || c.body.len()
            + c.note.len()
            + c.title.len()
            + c.source.len()
            + c.tags.len()
            + c.summary.len()
            > MAX_TEXT
        || c.original.len() > MAX_TEXT
        || (c.count == 0
            && c.audio.is_empty()
            && c.body.trim().is_empty()
            && c.source.trim().is_empty())
    {
        return Err("无效摘录".into());
    }
    Ok(())
}

// 不覆盖同名文件。响应丢失时只接受字节完全一致的重放。
pub(crate) fn publish(path: &Path, data: &[u8]) -> Result<()> {
    if path.exists() {
        if fs::read(path)? != data {
            return Err("已有不同内容".into());
        }
        return Ok(());
    }
    let dir = path.parent().unwrap();
    fs::create_dir_all(dir)?;
    let mut file = tempfile::NamedTempFile::new_in(dir)?;
    file.write_all(data)?;
    file.as_file().sync_all()?;
    file.persist_noclobber(path)?;
    Ok(())
}

fn check_image_size(path: &Path) -> Result<()> {
    let m = fs::symlink_metadata(path)?;
    if !m.is_file() || m.len() == 0 || m.len() > MAX_IMAGE as u64 {
        return Err("图片无效".into());
    }
    Ok(())
}

fn image(path: &Path) -> Result<Vec<u8>> {
    check_image_size(path)?;
    Ok(fs::read(path)?)
}

// 编辑仍按完整文件版本防覆盖。引用只忽略受控属性区里的三种阅读标记，
// 正文里同名的文字、来源、标题、想法、标签和附件都照常参与版本校验。
pub fn memory_version(raw: &str) -> String {
    let mut digest = Sha256::new();
    let mut header = raw.starts_with("---\n") || raw.starts_with("---\r\n");
    for (index, line) in raw.split_inclusive('\n').enumerate() {
        if header && index > 0 {
            let field = line.trim_end_matches(['\n', '\r']);
            if field == "---" {
                header = false;
            }
            if matches!(
                field.split_once(": "),
                Some(("favorite" | "read" | "later", "true" | "false"))
            ) {
                continue;
            }
        }
        digest.update(line.as_bytes());
    }
    format!("{:x}", digest.finalize())
}

pub struct Store {
    pub root: PathBuf,
    pub incoming: Option<PathBuf>,
    pub(crate) db: Connection,
}

impl Store {
    pub fn open(root: PathBuf, incoming: Option<PathBuf>) -> Result<Self> {
        fs::create_dir_all(root.join("pending"))?;
        let db = Connection::open(root.join("inbox.sqlite"))?;
        db.execute_batch(
            "CREATE TABLE IF NOT EXISTS records (
            id TEXT PRIMARY KEY, created INTEGER NOT NULL, files TEXT NOT NULL
        ); CREATE INDEX IF NOT EXISTS recent ON records(created DESC);
        CREATE TABLE IF NOT EXISTS destination (slot INTEGER PRIMARY KEY CHECK(slot=1), scope TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS replicas (
          id TEXT PRIMARY KEY, scope TEXT NOT NULL, path TEXT NOT NULL, base TEXT,
          dirty INTEGER NOT NULL DEFAULT 1, conflict TEXT, UNIQUE(scope,path));
        CREATE TRIGGER IF NOT EXISTS capture_target AFTER INSERT ON records
          BEGIN INSERT INTO replicas(id,scope,path)
          SELECT NEW.id,scope,'clip-'||NEW.id||'.md' FROM destination; END;",
        )?;
        Ok(Self { root, incoming, db })
    }

    fn pending(&self, id: &str) -> Result<PathBuf> {
        if !valid_id(id) {
            return Err("无效编号".into());
        }
        Ok(self.root.join("pending").join(id))
    }

    pub fn stage(&self, id: &str, index: usize, bytes: &[u8]) -> Result<()> {
        if index >= MAX_COUNT || bytes.is_empty() || bytes.len() > MAX_IMAGE {
            return Err("图片超限".into());
        }
        publish(&self.pending(id)?.join(format!("{index}.bin")), bytes)
    }

    // 未确认的录音只放入本机草稿区。磁盘文件以实际字节的摘要命名，前端从不传入路径。
    pub fn stage_audio(&self, path: &Path, ext: &str) -> Result<String> {
        if !media::audio_ext(ext) {
            return Err("不支持的音频格式".into());
        }
        let info = fs::symlink_metadata(path)?;
        if !info.is_file() || info.len() == 0 || info.len() > media::MAX_AUDIO as u64 {
            return Err("录音无效或过大".into());
        }
        let bytes = fs::read(path)?;
        let name = format!("{:x}.{ext}", Sha256::digest(&bytes));
        publish(&self.root.join("draft-audio").join(&name), &bytes)?;
        Ok(name)
    }
    pub fn draft_audio(&self, name: &str) -> Result<Vec<u8>> {
        if !media::is_audio(name) {
            return Err("请选择录音".into());
        }
        Self::verified(&self.root.join("draft-audio"), name)
    }
    pub fn drop_audio(&self, name: &str) -> Result<()> {
        if !media::valid_name(name) || !media::is_audio(name) {
            return Err("录音名称无效".into());
        }
        let path = self.root.join("draft-audio").join(name);
        if path.try_exists()? {
            fs::remove_file(path)?;
        }
        Ok(())
    }
    pub fn accept(&self, c: &Capture) -> Result<()> {
        check(c)?;
        let dir = self.pending(&c.id)?;
        let manifest = dir.join("manifest.json");
        let serialized = serde_json::to_vec(c)?;
        // 响应丢失时，已接收清单可直接核对。不要再次要求已移交的临时录音。
        if manifest.try_exists()? {
            return publish(&manifest, &serialized);
        }
        for n in 0..c.count {
            check_image_size(&dir.join(format!("{n}.bin")))?;
        }
        for name in &c.audio {
            let bytes = self.draft_audio(name)?;
            publish(&self.root.join("library/attachments").join(name), &bytes)?;
        }
        publish(&manifest, &serialized)?;
        // 清单落盘后由导入队列接管。延迟到重试导入时删除，可能误删新草稿引用的同名录音。
        for file in &c.audio {
            let _ = self.drop_audio(file);
        }
        Ok(())
    }

    // App Group 和私有目录可能不在同一卷。先复制并发布本机清单再删除共享副本。
    fn import(&self, path: &Path, id: &str) -> Result<()> {
        let c: Capture = serde_json::from_slice(&fs::read(path.join("manifest.json"))?)?;
        check(&c)?;
        if c.id != id {
            return Err("导入的记录与原件不符".into());
        }
        if !self.recorded(id)? {
            for n in 0..c.count {
                self.stage(id, n, &image(&path.join(format!("{n}.bin")))?)?;
            }
            self.accept(&c)?;
        }
        fs::remove_dir_all(path)?;
        Ok(())
    }

    pub fn submitted(&self, id: &str) -> Result<bool> {
        Ok(self.pending(id)?.join("manifest.json").try_exists()? || self.recorded(id)?)
    }

    fn recorded(&self, id: &str) -> Result<bool> {
        Ok(self.db.query_row(
            "SELECT EXISTS(SELECT 1 FROM records WHERE id=?1)",
            [id],
            |r| r.get(0),
        )?)
    }

    pub fn recover(&self) -> Result<(Vec<String>, Vec<String>)> {
        let mut failed = vec![];
        if let Some(dir) = &self.incoming {
            fs::create_dir_all(dir)?;
            for entry in fs::read_dir(dir)? {
                let item = entry?;
                let id = item.file_name().to_string_lossy().into_owned();
                if valid_id(&id)
                    && item.file_type()?.is_dir()
                    && self.import(&item.path(), &id).is_err()
                {
                    failed.push(id);
                }
            }
        }
        let mut ids = vec![];
        for entry in fs::read_dir(self.root.join("pending"))? {
            let item = entry?;
            let id = item.file_name().to_string_lossy().into_owned();
            if !valid_id(&id) || !item.file_type()?.is_dir() {
                continue;
            }
            if self.recorded(&id)? {
                let _ = fs::remove_dir_all(item.path());
            } else if item.path().join("manifest.json").is_file() {
                ids.push(id);
            }
        }
        Ok((ids, failed))
    }

    // 在主应用和分享扩展间移动失败时，原件仍可能只在共享收件区。
    pub fn receipt(&self, id: &str) -> Result<Capture> {
        let mut dir = self.pending(id)?;
        if self.recorded(id)? {
            return Err("已经导入".into());
        }
        if !dir.join("manifest.json").is_file() {
            dir = self
                .incoming
                .as_ref()
                .ok_or("暂时无法读取待导入的资料")?
                .join(id);
        }
        let item: Capture = serde_json::from_slice(&fs::read(dir.join("manifest.json"))?)?;
        check(&item)?;
        if item.id != id {
            return Err("导入的记录与原件不符".into());
        }
        Ok(item)
    }

    // 用户确认后用同一编号收下文字或新选的图片。先逐份保留原件，
    // 再走常规提交；提交出错不删旧清单，下次恢复只认一个编号。
    pub fn repair(
        &self,
        id: &str,
        replacement: Option<&str>,
        count: usize,
        markdown: Option<&str>,
        convert: fn(&Path, &Path) -> Result<()>,
    ) -> Result<Prepared> {
        let mut capture = self.receipt(id)?;
        let files = if let Some(other) = replacement {
            if other == id
                || !(1..=MAX_COUNT).contains(&count)
                || self.pending(other)?.join("manifest.json").exists()
                || self.recorded(other)?
            {
                return Err("请选择新图片".into());
            }
            let mut temp = capture.clone();
            temp.id = other.to_string();
            temp.count = count;
            self.prepare_images(temp, convert)?.files
        } else {
            Vec::new()
        };
        capture.count = files.len();
        check(&capture)?;
        let prepared = Prepared { capture, files };
        let Some(markdown) = markdown else {
            return Ok(prepared);
        };
        let backup = self.root.join("originals").join(id).join("receipt");
        for dir in [
            Some(self.pending(id)?),
            self.incoming.as_ref().map(|p| p.join(id)),
        ]
        .into_iter()
        .flatten()
        {
            if !dir.join("manifest.json").is_file() {
                continue;
            }
            for name in std::iter::once("manifest.json".to_string())
                .chain((0..MAX_COUNT).map(|n| format!("{n}.bin")))
            {
                let path = dir.join(&name);
                if path.try_exists()? {
                    let meta = fs::symlink_metadata(&path)?;
                    if !meta.is_file() || meta.len() > MAX_IMAGE as u64 {
                        return Err("无法备份原文件".into());
                    }
                    publish(&backup.join(name), &fs::read(path)?)?;
                }
            }
        }
        self.commit(&prepared, markdown)?;
        if let Some(other) = replacement {
            let _ = fs::remove_dir_all(self.pending(other)?);
        }
        Ok(prepared)
    }

    pub fn prepare(&self, id: &str, convert: fn(&Path, &Path) -> Result<()>) -> Result<Prepared> {
        let dir = self.pending(id)?;
        let c: Capture = serde_json::from_slice(&fs::read(dir.join("manifest.json"))?)?;
        check(&c)?;
        if c.id != id {
            return Err("清单不匹配".into());
        }
        self.prepare_images(c, convert)
    }

    fn prepare_images(
        &self,
        c: Capture,
        convert: fn(&Path, &Path) -> Result<()>,
    ) -> Result<Prepared> {
        let id = &c.id;
        let dir = self.pending(id)?;
        let mut files = vec![];
        for n in 0..c.count {
            let path = dir.join(format!("{n}.bin"));
            let name = self.archive_image(&path, &dir, id, n, convert)?;
            files.push(name);
        }
        Ok(Prepared { capture: c, files })
    }

    fn archive_image(
        &self,
        path: &Path,
        dir: &Path,
        id: &str,
        n: usize,
        convert: fn(&Path, &Path) -> Result<()>,
    ) -> Result<String> {
        let mut bytes = image(path)?;
        let png = bytes.starts_with(b"\x89PNG\r\n\x1a\n");
        let jpg = bytes.starts_with(&[255, 216, 255]);
        let ext = if (png || jpg) && bytes.len() <= 3 * 1024 * 1024 {
            if png {
                "png"
            } else {
                "jpg"
            }
        } else {
            // 转换只影响桌面兼容副本。原文件不随收件目录清理。
            publish(&self.root.join(format!("originals/{id}/{n}.bin")), &bytes)?;
            let output = dir.join(format!("{n}.jpg"));
            if !output.exists() {
                convert(path, &output)?;
            }
            bytes = image(&output)?;
            if !bytes.starts_with(&[255, 216, 255]) || bytes.len() > 3 * 1024 * 1024 {
                return Err("无法转换照片".into());
            }
            "jpg"
        };
        let name = format!("{:x}.{ext}", Sha256::digest(&bytes));
        publish(&self.root.join("library/attachments").join(&name), &bytes)?;
        Ok(name)
    }

    // 已有笔记新增照片时也走同一套格式转换和校验。临时文件不进入新记录的恢复队列。
    pub fn edit_image(
        &self,
        bytes: &[u8],
        convert: fn(&Path, &Path) -> Result<()>,
    ) -> Result<String> {
        if bytes.is_empty() || bytes.len() > MAX_IMAGE {
            return Err("图片超限".into());
        }
        let tmp = tempfile::tempdir_in(&self.root)?;
        let input = tmp.path().join("0.bin");
        publish(&input, bytes)?;
        let id = format!("{:x}", Sha256::digest(bytes));
        self.archive_image(&input, tmp.path(), &id, 0, convert)
    }

    pub fn commit(&self, prepared: &Prepared, markdown: &str) -> Result<()> {
        let c = &prepared.capture;
        let expected = format!("---\nmagpieId: \"{}\"\n", c.id);
        if !markdown.starts_with(&expected) || markdown.len() > 4 * 1024 * 1024 {
            return Err("正文无效".into());
        }
        let audio: Vec<_> = crate::nas::attachments(markdown)?
            .into_iter()
            .filter(|file| media::is_audio(file))
            .collect();
        if audio != c.audio {
            return Err("录音清单不一致".into());
        }
        for name in &c.audio {
            self.attachment(name)?;
        }
        let all: Vec<_> = c.audio.iter().chain(&prepared.files).collect();
        let created = chrono::DateTime::parse_from_rfc3339(&c.created)?.timestamp_millis();
        publish(
            &self.root.join(format!("library/{}.md", c.id)),
            markdown.as_bytes(),
        )?;
        self.db.execute(
            "INSERT OR IGNORE INTO records(id,created,files) VALUES (?1,?2,?3)",
            params![c.id, created, serde_json::to_string(&all)?],
        )?;
        let _ = fs::remove_dir_all(self.pending(&c.id)?);
        Ok(())
    }

    pub fn usage(&self) -> Result<LibraryUsage> {
        Ok(LibraryUsage {
            records: self
                .db
                .query_row("SELECT COUNT(*) FROM records", [], |r| r.get(0))?,
            bytes: folder_bytes(&self.root.join("library"))?
                + folder_bytes(&self.root.join("originals"))?,
        })
    }

    // SQLite 只负责排序，原文和版本来自同一次读取。知识库只要第一页，
    // 查找时由前端串行读取其余页，避免把整个库塞进一次 IPC。
    pub fn page(&self, offset: u32) -> Result<Vec<(String, String, String)>> {
        let mut query = self.db.prepare(
            "SELECT id FROM records ORDER BY created DESC, rowid DESC LIMIT 50 OFFSET ?1",
        )?;
        let mut rows = vec![];
        for id in query.query_map([offset], |row| row.get::<_, String>(0))? {
            let id = id?;
            if !valid_id(&id) {
                return Err("无效编号".into());
            }
            let raw = fs::read_to_string(self.root.join(format!("library/{id}.md")))?;
            let version = format!("{:x}", Sha256::digest(raw.as_bytes()));
            rows.push((id, raw, version));
        }
        Ok(rows)
    }

    // 只允许修改已有记录。应用内写入共用同一把锁，丢弃过期详情页的写入。
    pub fn update(&self, id: &str, version: &str, raw: &str) -> Result<String> {
        self.update_with_images(id, version, raw, None)
    }

    pub fn update_with_images(
        &self,
        id: &str,
        version: &str,
        raw: &str,
        images: Option<&[String]>,
    ) -> Result<String> {
        if !valid_id(id)
            || !self.recorded(id)?
            || raw.len() > 4 * 1024 * 1024
        {
            return Err("无效记录".into());
        }
        let dir = self.root.join("library");
        let path = dir.join(format!("{id}.md"));
        let old = fs::read(&path)?;
        if format!("{:x}", Sha256::digest(&old)) != version {
            return Err("记录已变化".into());
        }
        let old = std::str::from_utf8(&old)?;
        if crate::nas::identity(raw).as_deref() != Some(id) {
            // 旧摘录只接受同一路径和创建时间的修改。正常记录不能移除或替换编号。
            let remote: String = self.db.query_row(
                "SELECT path FROM replicas WHERE id=?1 AND base IS NOT NULL",
                [id],
                |r| r.get(0),
            )?;
            if crate::nas::identity(old).is_some()
                || crate::nas::document_id(&remote, old).as_deref() != Some(id)
                || crate::nas::document_id(&remote, raw).as_deref() != Some(id)
            {
                return Err("无效记录".into());
            }
        }
        let before = crate::nas::attachments(old)?;
        let after = crate::nas::attachments(raw)?;
        if let Some(expected) = images {
            if !before
                .iter()
                .filter(|p| media::is_audio(p))
                .eq(after.iter().filter(|p| media::is_audio(p)))
                || !expected
                    .iter()
                    .eq(after.iter().filter(|p| !media::is_audio(p)))
            {
                return Err("附件清单不一致".into());
            }
            for name in expected {
                if !before.contains(name) {
                    self.attachment(name)?;
                }
            }
        } else if before != after {
            return Err("校对时请保留原有附件".into());
        }
        let mut file = tempfile::NamedTempFile::new_in(dir)?;
        file.write_all(raw.as_bytes())?;
        file.as_file().sync_all()?;
        // 先标为待同步，再原子替换。断电最多多核对一次，不遗漏已落盘的编辑。
        self.db
            .execute("UPDATE replicas SET dirty=1 WHERE id=?1", [id])?;
        file.persist(path)?;
        Ok(format!("{:x}", Sha256::digest(raw.as_bytes())))
    }

    pub fn attachment(&self, name: &str) -> Result<Vec<u8>> {
        Self::verified(&self.root.join("library/attachments"), name)
    }

    fn verified(dir: &Path, name: &str) -> Result<Vec<u8>> {
        if !media::valid_name(name) {
            return Err("附件名称无效".into());
        }
        let path = dir.join(name);
        let info = fs::symlink_metadata(&path)?;
        if !info.is_file() || info.len() == 0 || info.len() > media::limit(name) as u64 {
            return Err("附件无效".into());
        }
        let bytes = fs::read(path)?;
        if format!("{:x}", Sha256::digest(&bytes)) != name[..64] {
            return Err("附件不完整".into());
        }
        Ok(bytes)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn search_can_read_older_records_and_reject_stale_edits() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let db = Store::open(temp.path().into(), None)?;
        assert_eq!(
            db.usage()?,
            LibraryUsage {
                records: 0,
                bytes: 0
            }
        );
        for i in 0..52 {
            let capture = Capture {
                id: format!("{i:032x}"),
                count: 0,
                ..sample()
            };
            db.accept(&capture)?;
            let md = format!("---\nmagpieId: \"{}\"\n---\n正文", capture.id);
            db.commit(&db.prepare(&capture.id, no_conversion)?, &md)?;
        }
        assert_eq!(db.page(0)?.len(), 50);
        assert_eq!(db.usage()?.records, 52);
        let older = db.page(50)?;
        assert_eq!(older.len(), 2);
        let (id, raw, v) = &older[1];
        let edit = raw.replace("---\n正文", "favorite: true\n---\n正文");
        let next = db.update(id, v, &edit)?;
        assert_ne!(v, &next);
        assert!(db.update(id, v, raw).is_err());
        assert!(db.update("../bad", &next, raw).is_err());
        assert_eq!(db.page(50)?[1].1, edit);
        Ok(())
    }

    const PNG: &[u8] = b"\x89PNG\r\n\x1a\nfirst";
    const JPG: &[u8] = b"\xff\xd8\xffsecond";

    fn sample() -> Capture {
        Capture {
            id: "a".repeat(32),
            created: "2026-12-19T20:00:00.000+08:00".into(),
            body: "文字".into(),
            title: String::new(),
            tags: String::new(),
            summary: String::new(),
            original: String::new(),
            projects: None,
            source: String::new(),
            note: String::new(),
            count: 2,
            audio: vec![],
        }
    }

    fn no_conversion(_: &Path, _: &Path) -> Result<()> {
        Err("不支持的图片".into())
    }

    #[test]
    fn organization_fields_survive_recovery_and_old_receipts_still_load() -> Result<()> {
        let legacy = serde_json::to_value(sample())?;
        for field in ["tags", "summary", "magpieOriginal", "magpieProjects"] {
            assert!(legacy.get(field).is_none());
        }
        let capture = Capture {
            count: 0,
            tags: "轮渡，时刻表".into(),
            summary: "图片说明（AI）：轮渡时刻表".into(),
            original: "嗯，九点出发".into(),
            projects: Some(vec!["project1".into()]),
            ..serde_json::from_value::<Capture>(legacy)?
        };
        let temp = tempfile::tempdir()?;
        let open = || Store::open(temp.path().to_owned(), None);
        open()?.accept(&capture)?;
        let saved = open()?.prepare(&capture.id, no_conversion)?.capture;
        assert_eq!(saved.tags, capture.tags);
        assert_eq!(saved.summary, capture.summary);
        assert_eq!(saved.original, capture.original);
        assert_eq!(saved.projects, capture.projects);
        Ok(())
    }

    #[test]
    fn inline_image_edits_check_version_and_attachment_manifest() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let db = Store::open(temp.path().to_owned(), None)?;
        let c = Capture {
            count: 0,
            ..sample()
        };
        db.accept(&c)?;
        let prepared = db.prepare(&c.id, no_conversion)?;
        let raw = format!("---\nmagpieId: \"{}\"\n---\n\n## 摘录\n\n正文\n", c.id);
        db.commit(&prepared, &raw)?;
        let version = &db.page(0)?[0].2;
        let name = db.edit_image(PNG, no_conversion)?;
        let edited = format!("{raw}\n![图片1]\n\n![MagpieClip](attachments/{name})\n");
        let expected = Some(std::slice::from_ref(&name));
        assert!(db.update(&c.id, version, &edited).is_err());
        assert!(db
            .update_with_images(&c.id, version, &edited, Some(&[]))
            .is_err());
        let missing = format!("{}.png", "0".repeat(64));
        assert!(db
            .update_with_images(
                &c.id,
                version,
                &edited.replace(&name, &missing),
                Some(&[missing])
            )
            .is_err());
        let next = db.update_with_images(&c.id, version, &edited, expected)?;
        assert_eq!(db.attachment(&name)?, PNG);
        assert!(db
            .update_with_images(&c.id, version, &raw, Some(&[]))
            .is_err());
        db.update_with_images(&c.id, &next, &raw, Some(&[]))?;
        assert_eq!(db.page(0)?[0].1, raw);
        Ok(())
    }

    #[test]
    fn audio_survives_restart_transcript_edit_and_draft_discard() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let open = || Store::open(temp.path().to_owned(), None);
        let db = open()?;
        let path = temp.path().join("voice.m4a");
        let original = b"original audio bytes";
        fs::write(&path, original)?;
        let name = db.stage_audio(&path, "m4a")?;
        let c = Capture {
            count: 0,
            body: String::new(),
            audio: vec![name.clone()],
            ..sample()
        };
        assert_eq!(db.draft_audio(&name)?, original);
        db.accept(&c)?;
        assert!(db.draft_audio(&name).is_err());
        db.accept(&c)?;
        drop(db);
        let db = open()?;
        assert_eq!(db.recover()?, (vec![c.id.clone()], vec![]));
        let prepared = db.prepare(&c.id, no_conversion)?;
        let header = format!("---\nmagpieId: \"{}\"\n---\n\n## 摘录\n", c.id);
        let md = format!("{header}\n[原始录音](attachments/{name})\n");
        assert!(db.commit(&prepared, &header).is_err());
        // 同一录音已被加入新草稿。旧记录恢复时不能动这份草稿。
        db.stage_audio(&path, "m4a")?;
        db.commit(&prepared, &md)?;
        assert_eq!(db.draft_audio(&name)?, original);
        db.drop_audio(&name)?;
        let rows = db.page(0)?;
        let version = &rows[0].2;
        assert!(db.update(&c.id, version, &header).is_err());
        assert!(db
            .update_with_images(&c.id, version, &header, Some(&[]))
            .is_err());
        let edited = md.replace("## 摘录", "## 摘录\n校对后");
        db.update(&c.id, version, &edited)?;
        assert_ne!(memory_version(&md), memory_version(&edited));
        assert_eq!(db.attachment(&name)?, original);
        Ok(())
    }

    #[test]
    fn audio_rejects_invalid_size_count_name_and_modified_bytes() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let db = Store::open(temp.path().to_owned(), None)?;
        let path = temp.path().join("voice.wav");
        let file = fs::File::create(&path)?;
        assert!(db.stage_audio(&path, "wav").is_err());
        file.set_len(media::MAX_AUDIO as u64 + 1)?;
        assert!(db.stage_audio(&path, "wav").is_err());
        fs::write(&path, b"audio")?;
        assert!(db.stage_audio(&path, "bin").is_err());
        let name = db.stage_audio(&path, "wav")?;
        assert!(db.drop_audio(&format!("../{name}")).is_err());
        let mut c = Capture {
            count: 0,
            audio: vec![name.clone(); MAX_COUNT + 1],
            ..sample()
        };
        assert!(db.accept(&c).is_err());
        c.audio.truncate(1);
        fs::write(temp.path().join("draft-audio").join(name), b"modified")?;
        assert!(db.accept(&c).is_err());
        assert!(!db.submitted(&c.id)?);
        Ok(())
    }

    #[test]
    fn import_and_replay_after_crash() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let root = temp.path().join("private");
        let incoming = temp.path().join("Incoming");
        let open = || Store::open(root.clone(), Some(incoming.clone()));
        let db = open()?;
        let c = sample();
        let temp_item = incoming.join(".loading-test");
        fs::create_dir_all(&temp_item)?;
        fs::write(temp_item.join("manifest.json"), serde_json::to_vec(&c)?)?;
        fs::write(temp_item.join("0.bin"), PNG)?;
        assert_eq!(db.recover()?, (vec![], vec![]));
        let item = incoming.join(&c.id);
        fs::rename(temp_item, &item)?;
        assert_eq!(db.recover()?, (vec![], vec![c.id.clone()]));
        assert!(item.exists());
        fs::write(item.join("1.bin"), JPG)?;
        assert_eq!(db.recover()?, (vec![c.id.clone()], vec![]));
        assert!(!item.exists());
        let prepared = db.prepare(&c.id, no_conversion)?;
        assert_eq!(db.attachment(&prepared.files[0])?, PNG);
        assert_eq!(db.attachment(&prepared.files[1])?, JPG);
        let md = format!("---\nmagpieId: \"{}\"\n---\n文字", c.id);
        let path = root.join(format!("library/{}.md", c.id));
        // 模拟已写正文，SQLite 尚未提交就被系统结束。
        fs::write(&path, &md)?;
        drop(db);
        let db = open()?;
        assert_eq!(db.recover()?, (vec![c.id.clone()], vec![]));
        let recovered = db.prepare(&c.id, no_conversion)?;
        assert!(db.commit(&recovered, &(md.clone() + "不同内容")).is_err());
        assert_eq!(fs::read_to_string(path)?, md);
        db.commit(&recovered, &md)?;
        fs::create_dir_all(&item)?;
        fs::write(item.join("manifest.json"), serde_json::to_vec(&c)?)?;
        assert_eq!(db.recover()?, (vec![], vec![]));
        assert_eq!(
            db.page(0)?,
            vec![(
                c.id,
                md.clone(),
                format!("{:x}", Sha256::digest(md.as_bytes()))
            )]
        );
        Ok(())
    }

    #[test]
    fn partial_or_failed_conversion_keeps_source() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let db = Store::open(temp.path().into(), None)?;
        let c = sample();
        db.stage(&c.id, 0, b"original")?;
        assert!(db.accept(&c).is_err());
        assert!(db.recover()?.0.is_empty());
        db.stage(&c.id, 1, JPG)?;
        db.accept(&c)?;
        assert!(db.prepare(&c.id, no_conversion).is_err());
        assert_eq!(db.recover()?.0, vec![c.id.clone()]);
        assert!(db.page(0)?.is_empty());
        let fixed = db.prepare(&c.id, |_, dest| Ok(fs::write(dest, JPG)?))?;
        assert_eq!(fixed.files[0], fixed.files[1]);
        let md = format!("---\nmagpieId: \"{}\"\n---\n", c.id);
        db.commit(&fixed, &md)?;
        assert_eq!(
            db.usage()?.bytes,
            (md.len() + JPG.len() + b"original".len()) as u64
        );
        assert_eq!(
            fs::read(temp.path().join(format!("originals/{}/0.bin", c.id)))?,
            b"original"
        );
        Ok(())
    }

    #[test]
    fn refuses_unsafe_names_overwrite_and_unconfirmed_inputs() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let db = Store::open(temp.path().into(), None)?;
        let c = sample();
        assert!(db.stage("../outside", 0, PNG).is_err());
        assert!(db.attachment("../outside.jpg").is_err());
        assert!(db.stage(&c.id, MAX_COUNT, JPG).is_err());
        db.stage(&c.id, 0, PNG)?;
        assert!(db.stage(&c.id, 0, JPG).is_err());
        assert!(db
            .accept(&Capture {
                count: 0,
                body: String::new(),
                ..c
            })
            .is_err());
        Ok(())
    }

    #[test]
    fn reading_markers_do_not_change_evidence_version() {
        let original = "---\ntitle: \"轮渡\"\n---\n航线\nread: true\n";
        let marked = original.replace("title:", "favorite: true\nlater: false\nread: true\ntitle:");
        assert_eq!(memory_version(original), memory_version(&marked));
        assert_eq!(
            memory_version(original),
            format!("{:x}", Sha256::digest(original))
        );
        assert_ne!(
            memory_version(&marked),
            memory_version(&marked.replace("航线", "改道"))
        );
        assert_ne!(
            memory_version(&marked),
            memory_version(&marked.replace("轮渡", "游轮"))
        );
        assert_ne!(
            memory_version(original),
            memory_version(original.trim_end_matches("read: true\n"))
        );
    }

    #[test]
    fn broken_photo_can_be_archived_without_losing_text_or_reimporting() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let root = temp.path().join("private");
        let incoming = temp.path().join("incoming");
        let db = Store::open(root.clone(), Some(incoming.clone()))?;
        let c = sample();
        assert!(!db.submitted(&c.id)?);
        let dir = incoming.join(&c.id);
        fs::create_dir_all(&dir)?;
        fs::write(dir.join("manifest.json"), serde_json::to_vec(&c)?)?;
        fs::write(dir.join("0.bin"), b"unreadable")?;
        assert_eq!(db.recover()?.1, vec![c.id.clone()]);
        let plan = db.repair(&c.id, None, 0, None, no_conversion)?;
        assert_eq!(plan.capture.body, c.body);
        assert!(plan.files.is_empty());
        assert!(db
            .repair(&c.id, None, 0, Some("invalid"), no_conversion)
            .is_err());
        assert_eq!(db.receipt(&c.id)?.count, 2);
        let md = format!("---\nmagpieId: \"{}\"\n---\n文字", c.id);
        db.repair(&c.id, None, 0, Some(&md), no_conversion)?;
        assert_eq!(
            fs::read(root.join("originals").join(&c.id).join("receipt/0.bin"))?,
            b"unreadable"
        );
        assert!(db.submitted(&c.id)?);
        assert!(db.repair(&c.id, None, 0, Some(&md), no_conversion).is_err());
        assert_eq!(db.recover()?, (vec![], vec![]));
        assert_eq!(db.page(0)?.len(), 1);
        Ok(())
    }

    #[test]
    fn repair_replaces_pictures_under_the_same_id_without_publishing_a_second_capture() -> Result<()>
    {
        let temp = tempfile::tempdir()?;
        let db = Store::open(temp.path().into(), None)?;
        let mut c = sample();
        c.body.clear();
        db.stage(&c.id, 0, b"unreadable")?;
        db.stage(&c.id, 1, PNG)?;
        db.accept(&c)?;
        assert!(db.prepare(&c.id, no_conversion).is_err());
        assert!(db.repair(&c.id, None, 0, None, no_conversion).is_err());
        assert!(db.submitted(&c.id)?);
        let alt = "e".repeat(32);
        db.stage(&alt, 0, JPG)?;
        assert_eq!(db.recover()?.0, vec![c.id.clone()]);
        let fresh = db.repair(&c.id, Some(&alt), 1, None, no_conversion)?;
        let md = format!(
            "---\nmagpieId: \"{}\"\n---\n![MagpieClip](attachments/{})",
            c.id, fresh.files[0]
        );
        db.repair(&c.id, Some(&alt), 1, Some(&md), no_conversion)?;
        assert_eq!(db.recover()?, (vec![], vec![]));
        assert_eq!(db.page(0)?[0].0, c.id);
        assert_eq!(db.attachment(&fresh.files[0])?, JPG);
        assert!(db.receipt(&alt).is_err());
        Ok(())
    }
}
