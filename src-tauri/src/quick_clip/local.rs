//! 相对路径以 / 分段。所有入口都检查各级目录，不能通过链接跳出知识库。
use super::library::{valid_name, valid_path};
use std::{
    fs::{self, Metadata, OpenOptions},
    io::{Read, Write},
    path::{Path, PathBuf},
    sync::Mutex,
};

const MAX_SIZE: u64 = 4 * 1024 * 1024;
pub(super) fn valid_attachment(path: &str) -> bool {
    path.strip_prefix("attachments/")
        .is_some_and(super::media::valid_name)
}
const CONFLICT: &str = "摘录已变化，请刷新后重试";
// 同一应用内不同窗口的校验和提交串行执行，外部修改在提交前再次检查。
static MUTATION: Mutex<()> = Mutex::new(());

fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}

fn linked(m: &Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        // Windows 目录联接也可能指向库外。
        if m.file_attributes() & 0x400 != 0 {
            return true;
        }
    }
    m.is_symlink()
}

fn directory(root: &Path, dir: &str, create: bool) -> Result<PathBuf, String> {
    if !root.is_absolute() || (!dir.is_empty() && !valid_path(dir)) {
        return Err("目录无效".into());
    }
    let mut path = root.to_owned();
    let check = |p: &Path| {
        let m = fs::symlink_metadata(p).map_err(err)?;
        if linked(&m) || !m.is_dir() {
            return Err("请选择实际文件夹".to_string());
        }
        Ok(())
    };
    check(&path)?;
    if !dir.is_empty() {
        for component in dir.split('/') {
            path.push(component);
            if create {
                match fs::create_dir(&path) {
                    Ok(()) => (),
                    Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => (),
                    Err(e) => return Err(err(e)),
                }
            }
            check(&path)?;
        }
    }
    Ok(path)
}

fn target(root: &Path, path: &str, file: bool) -> Result<PathBuf, String> {
    let (dir, name) = path.rsplit_once('/').unwrap_or(("", path));
    if !valid_path(path) || (file && !valid_name(name)) {
        return Err("路径无效".into());
    }
    Ok(directory(root, dir, false)?.join(name))
}

pub(super) fn entries(root: &Path, dir: &str) -> Result<Vec<(String, bool)>, String> {
    if root.is_absolute()
        && dir.is_empty()
        && matches!(fs::symlink_metadata(root), Err(e) if e.kind() == std::io::ErrorKind::NotFound)
    {
        return Ok(Vec::new());
    }
    let mut rows = Vec::new();
    for item in fs::read_dir(directory(root, dir, false)?).map_err(err)? {
        let entry = item.map_err(err)?;
        let Ok(name) = entry.file_name().into_string() else {
            continue;
        };
        let m = fs::symlink_metadata(entry.path()).map_err(err)?;
        if !linked(&m) && valid_path(&name) && (m.is_dir() || (m.is_file() && valid_name(&name))) {
            rows.push((name, m.is_dir()));
        }
    }
    rows.sort_unstable();
    Ok(rows)
}

fn regular(path: &Path, limit: u64) -> Result<Metadata, String> {
    let m = fs::symlink_metadata(path).map_err(err)?;
    if linked(&m) || !m.is_file() || m.len() > limit {
        return Err("文件无效或超过大小限制".into());
    }
    Ok(m)
}

pub(super) fn read(root: &Path, path: &str) -> Result<(String, String), String> {
    let (bytes, m) = read_file(target(root, path, true)?, MAX_SIZE as usize)?;
    let raw = String::from_utf8(bytes).map_err(err)?;
    let date: chrono::DateTime<chrono::Utc> =
        m.created().or_else(|_| m.modified()).map_err(err)?.into();
    Ok((raw, date.to_rfc3339()))
}

pub(super) fn read_bytes(root: &Path, path: &str) -> Result<Vec<u8>, String> {
    if !valid_attachment(path) {
        return Err("附件路径无效".into());
    }
    Ok(read_file(target(root, path, false)?, super::media::limit(path))?.0)
}

fn read_file(p: PathBuf, limit: usize) -> Result<(Vec<u8>, Metadata), String> {
    regular(&p, limit as u64)?;
    let mut options = OpenOptions::new();
    options.read(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        options.custom_flags(0x0020_0000); // FILE_FLAG_OPEN_REPARSE_POINT
    }
    #[cfg(target_os = "macos")]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(0x100); // O_NOFOLLOW
    }
    let file = options.open(p).map_err(err)?;
    let m = file.metadata().map_err(err)?;
    if !m.is_file() || linked(&m) {
        return Err("不能读取链接".into());
    }
    let mut data = Vec::new();
    file.take(limit as u64 + 1)
        .read_to_end(&mut data)
        .map_err(err)?;
    if data.len() > limit {
        return Err("文件超过大小限制".into());
    }
    Ok((data, m))
}

pub(super) fn create_bytes(root: &Path, path: &str, bytes: &[u8]) -> Result<(), String> {
    if !valid_attachment(path) || bytes.is_empty() || bytes.len() > super::media::limit(path) {
        return Err("附件路径无效或文件过大".into());
    }
    write_file(root, path, bytes, None, false)
}

pub(super) fn put(
    root: &Path,
    path: &str,
    body: &str,
    expected: Option<&str>,
) -> Result<(), String> {
    if body.len() as u64 > MAX_SIZE {
        return Err("摘录超过 4 MB".into());
    }
    write_file(root, path, body.as_bytes(), expected, true)
}

fn write_file(
    root: &Path,
    path: &str,
    body: &[u8],
    expected: Option<&str>,
    markdown: bool,
) -> Result<(), String> {
    let _guard = MUTATION.lock().map_err(err)?;
    let dest = target(root, path, markdown)?;
    // tempfile 在 Windows 通过 MoveFileExW 提交。历史版本路径容易超过 260 个字符，
    // 使用已校验父目录的扩展长度路径，文件名自身仍由 target 检查。
    #[cfg(windows)]
    let dest = fs::canonicalize(dest.parent().unwrap())
        .map_err(err)?
        .join(dest.file_name().unwrap());
    let mut tmp = tempfile::NamedTempFile::new_in(dest.parent().unwrap()).map_err(err)?;
    tmp.write_all(body).map_err(err)?;
    if expected.is_some() {
        let perms = regular(&dest, MAX_SIZE)?.permissions();
        if perms.readonly() {
            return Err("摘录为只读文件".into());
        }
        tmp.as_file().set_permissions(perms).map_err(err)?;
    }
    tmp.as_file().sync_all().map_err(err)?;
    if let Some(old) = expected {
        if read(root, path)?.0 != old {
            return Err(CONFLICT.into());
        }
        tmp.persist(dest).map_err(err)?;
    } else {
        tmp.persist_noclobber(dest).map_err(err)?;
    }
    Ok(())
}

pub(super) fn delete(root: &Path, path: &str, expected: &str) -> Result<(), String> {
    let _guard = MUTATION.lock().map_err(err)?;
    let dest = target(root, path, true)?;
    if read(root, path)?.0 != expected {
        return Err(CONFLICT.into());
    }
    fs::remove_file(dest).map_err(err)
}

pub(super) fn mkdir(root: &Path, dir: &str) -> Result<(), String> {
    let _guard = MUTATION.lock().map_err(err)?;
    if dir.is_empty() {
        return Err("请指定文件夹名称".into());
    }
    directory(root, dir, true).map(|_| ())
}

pub(super) fn rename_dir(root: &Path, from: &str, to: &str) -> Result<(), String> {
    let _guard = MUTATION.lock().map_err(err)?;
    if from.is_empty() || to.is_empty() {
        return Err("不能移动根目录".into());
    }
    let source = directory(root, from, false)?;
    let dest = target(root, to, false)?;
    if dest.starts_with(&source) || fs::symlink_metadata(&dest).is_ok() {
        return Err("目标已存在或位于源目录内".into());
    }
    move_exclusive(&source, &dest).map_err(err)
}

// fs::rename 可能覆盖空目录。用系统的不替换操作处理并发创建。
#[cfg(target_os = "macos")]
fn move_exclusive(from: &Path, to: &Path) -> std::io::Result<()> {
    use std::{
        ffi::{c_char, CString},
        os::unix::ffi::OsStrExt,
    };
    extern "C" {
        fn renamex_np(from: *const c_char, to: *const c_char, flags: u32) -> i32;
    }
    let from = CString::new(from.as_os_str().as_bytes())?;
    let to = CString::new(to.as_os_str().as_bytes())?;
    // 两个 C 字符串在整个调用期间有效，RENAME_EXCL = 0x4。
    if unsafe { renamex_np(from.as_ptr(), to.as_ptr(), 0x4) } == 0 {
        Ok(())
    } else {
        Err(std::io::Error::last_os_error())
    }
}

#[cfg(windows)]
fn move_exclusive(from: &Path, to: &Path) -> std::io::Result<()> {
    use std::os::windows::ffi::OsStrExt;
    #[link(name = "kernel32")]
    extern "system" {
        fn MoveFileW(from: *const u16, to: *const u16) -> i32;
    }
    let from: Vec<_> = from.as_os_str().encode_wide().chain([0]).collect();
    let to: Vec<_> = to.as_os_str().encode_wide().chain([0]).collect();
    // 两个路径的 UTF-16 缓冲区均以 NUL 结尾，MoveFileW 不替换已有目标。
    if unsafe { MoveFileW(from.as_ptr(), to.as_ptr()) } != 0 {
        Ok(())
    } else {
        Err(std::io::Error::last_os_error())
    }
}

#[cfg(not(any(windows, target_os = "macos")))]
fn move_exclusive(from: &Path, to: &Path) -> std::io::Result<()> {
    fs::rename(from, to)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn binary_attachments_are_bounded_and_immutable() {
        let base = tempfile::tempdir().unwrap();
        let root = base.path();
        mkdir(root, "attachments").unwrap();
        let path = format!("attachments/{}.png", "a".repeat(64));
        let png = b"\x89PNG\r\n\x1a\n\x00";
        create_bytes(root, &path, png).unwrap();
        assert!(create_bytes(root, &path, b"edit").is_err());
        assert_eq!(read_bytes(root, &path).unwrap(), png);
        assert!(entries(root, "attachments").unwrap().is_empty());
        for bad in ["attachments/../x.jpg", "attachments/a.png", "a.md"] {
            assert!(create_bytes(root, bad, png).is_err());
            assert!(read_bytes(root, bad).is_err());
        }
        let jpg = path.replace(".png", ".jpg");
        let big = vec![0; crate::quick_clip::media::MAX_IMAGE + 1];
        assert!(create_bytes(root, &jpg, &big).is_err());
        fs::write(root.join(&jpg), big).unwrap();
        assert!(read_bytes(root, &jpg).is_err());
        let audio = path.replace(".png", ".m4a");
        assert!(create_bytes(root, &audio, &[]).is_err());
        let large = fs::File::create(root.join(&audio)).unwrap();
        large
            .set_len(crate::quick_clip::media::MAX_AUDIO as u64 + 1)
            .unwrap();
        assert!(read_bytes(root, &audio).is_err());
    }

    #[test]
    fn nested_notes_keep_bytes_and_reject_stale_changes() {
        let base = tempfile::tempdir().unwrap();
        let root = base.path();
        let path = "旧稿/论文/多行.md";
        let raw = "\u{feff}---\r\ntags: [\"AI\"]\r\n---\r\n正文\r\n";
        mkdir(root, "旧稿/论文").unwrap();
        mkdir(root, "旧稿/论文").unwrap();
        mkdir(root, ".magpieclip-trash").unwrap();
        put(root, path, raw, None).unwrap();
        assert!(put(root, path, "重复", None).is_err());
        assert_eq!(read(root, path).unwrap().0, raw);
        fs::write(root.join("旧稿/论文/无关.txt"), "abc").unwrap();
        assert_eq!(
            entries(root, "旧稿/论文").unwrap(),
            [("多行.md".to_string(), false)]
        );
        assert!(entries(root, "")
            .unwrap()
            .contains(&(".magpieclip-trash".into(), true)));
        put(root, path, "新正文", Some(raw)).unwrap();
        assert!(delete(root, path, raw).is_err());
        assert!(put(root, path, "覆盖", Some(raw)).is_err());
        assert!(rename_dir(root, "旧稿", ".magpieclip-trash").is_err());
        assert!(rename_dir(root, "旧稿", "旧稿/子目录").is_err());
        rename_dir(root, "旧稿", "新稿").unwrap();
        let moved = "新稿/论文/多行.md";
        assert_eq!(read(root, moved).unwrap().0, "新正文");
        delete(root, moved, "新正文").unwrap();
        assert!(entries(root, "新稿/论文").unwrap().is_empty());
    }

    #[test]
    fn rejects_escaping_paths_and_links() {
        let base = tempfile::tempdir().unwrap();
        let root = base.path().join("root");
        fs::create_dir(&root).unwrap();
        let external = base.path().join("external.md");
        fs::write(&external, "outside").unwrap();
        for s in [
            "../external.md",
            "/external.md",
            "sub/../../external.md",
            "a\\b.md",
            "C:/a.md",
        ] {
            assert!(read(&root, s).is_err());
            assert!(put(&root, s, "bad", None).is_err());
            assert!(delete(&root, s, "outside").is_err());
        }
        assert!(mkdir(&root, "../newfolder").is_err());
        assert!(rename_dir(&root, "", "folder").is_err());
        #[cfg(unix)]
        std::os::unix::fs::symlink(base.path(), root.join("link")).unwrap();
        #[cfg(windows)]
        if let Err(e) = std::os::windows::fs::symlink_dir(base.path(), root.join("link")) {
            // 未启用开发者模式的 Windows 可能没有创建符号链接的权限。
            if e.raw_os_error() == Some(1314) {
                return;
            }
            panic!("{e}");
        }
        assert!(entries(&root, "link").is_err());
        assert!(mkdir(&root, "link/sub").is_err());
        assert!(put(&root, "link/external.md", "bad", Some("outside")).is_err());
        assert!(delete(&root, "link/external.md", "outside").is_err());
        assert_eq!(fs::read_to_string(external).unwrap(), "outside");
    }
}

// 仅在确认某一层确实不存在时才承认缺失，权限问题和链接都拒绝。
pub(super) fn missing(root: &Path, path: &str) -> Result<bool, String> {
    if !valid_path(path) {
        return Err("路径无效".into());
    }
    let mut current = directory(root, "", false)?;
    for part in path.split('/') {
        current.push(part);
        match fs::symlink_metadata(&current) {
            Ok(m) if linked(&m) => return Err("不能读取链接".into()),
            Ok(_) => (),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(true),
            Err(e) => return Err(err(e)),
        }
    }
    Ok(false)
}
