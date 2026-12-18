use std::{fs, io::{self, Write}, path::Path};

/// 文件名只由时间和冲突序号组成，选区、标题和 URL 都不会进入路径。
pub(super) fn write_note(dir: &Path, stamp: &str, content: &str) -> io::Result<()> {
    fs::create_dir_all(dir)?;
    if fs::symlink_metadata(dir)?.is_symlink() {
        return Err(io::Error::new(io::ErrorKind::InvalidInput, "请选择实际目录"));
    }
    for i in 0..100 {
        let path = dir.join(format!("{stamp}-{i:02}.md"));
        let mut file = match fs::OpenOptions::new().write(true).create_new(true).open(&path) {
            Err(e) if e.kind()==io::ErrorKind::AlreadyExists => continue,
            result => result?,
        };
        let result = file.write_all(content.as_bytes()).and_then(|_| file.sync_all());
        if result.is_err() {
            drop(file);
            let _ = fs::remove_file(path);
        }
        return result;
    }
    Err(io::ErrorKind::AlreadyExists.into())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn collision_keeps_both_notes() {
        let dir = std::env::temp_dir().join(format!("magpie-test-{}-{:?}", std::process::id(), std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos()));
        fs::create_dir(&dir).unwrap();
        for (i, body) in ["中文\n**bold**", "第二条"].iter().enumerate() {
            write_note(&dir,"same",body).unwrap();
            let p=dir.join(format!("same-{i:02}.md"));
            assert_eq!(fs::read_to_string(p).unwrap(),*body);
        }
        for i in 0..2 { fs::remove_file(dir.join(format!("same-{i:02}.md"))).unwrap(); }
        fs::remove_dir(dir).unwrap();
    }
}
