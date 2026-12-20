// 客户端只解析受管附件。引用必须与实际媒体类型匹配，正文里的任意路径不进入同步。
pub const MAX_AUDIO: usize = 32 * 1024 * 1024;
pub const MAX_IMAGE: usize = 3 * 1024 * 1024;
pub const RECORDING: &str = "[原始录音](";
pub const PHOTO: &str = "![MagpieClip](";
pub fn audio_ext(ext: &str) -> bool {
    matches!(
        ext,
        "m4a" | "mp3" | "wav" | "aac" | "flac" | "caf" | "aiff" | "aif"
    )
}
pub fn is_audio(path: &str) -> bool {
    path.rsplit_once('.').is_some_and(|(_, ext)| audio_ext(ext))
}
pub fn limit(path: &str) -> usize {
    if is_audio(path) {
        MAX_AUDIO
    } else {
        MAX_IMAGE
    }
}
pub fn valid_name(file: &str) -> bool {
    file.split_once('.').is_some_and(|(hash, ext)| {
        hash.len() == 64
            && hash.bytes().all(|b| matches!(b,b'0'..=b'9'|b'a'..=b'f'))
            && (matches!(ext, "png" | "jpg") || audio_ext(ext))
    })
}
pub fn reference(line: &str) -> Option<&str> {
    let audio = line.starts_with(RECORDING);
    let mut path = line
        .strip_prefix(if audio { RECORDING } else { PHOTO })?
        .strip_suffix(')')?;
    while let Some(rest) = path.strip_prefix("../") {
        path = rest
    }
    let file = path.strip_prefix("attachments/")?;
    (valid_name(file) && audio == is_audio(file)).then_some(path)
}

pub(crate) fn link(note: &str, path: &str) -> String {
    let prefix = if is_audio(path) {
        RECORDING
    } else {
        PHOTO
    };
    format!("{prefix}{}{path})", "../".repeat(note.matches('/').count()))
}
pub(crate) fn rebase(raw: &str, note: &str) -> String {
    if !raw.contains(PHOTO) && !raw.contains(RECORDING) {
        return raw.to_owned();
    }
    let mut offset = raw.len();
    let mut seen = false;
    for line in raw.split_inclusive('\n').rev() {
        if reference(line.trim_end_matches(['\r', '\n'])).is_some() {
            seen = true;
        } else if seen || !line.trim().is_empty() {
            break;
        }
        offset -= line.len();
    }
    let mut next = raw[..offset].to_owned();
    for line in raw[offset..].split_inclusive('\n') {
        let text = line.trim_end_matches(['\r', '\n']);
        if let Some(path) = reference(text) {
            next.push_str(&link(note, path));
            next.push_str(&line[text.len()..]);
        } else {
            next.push_str(line)
        }
    }
    next
}
// 沿用桌面回收站命名，仅带同步标记的副本能证明用户明确要求跨端删除。
// 旧回收站、普通文件缺失、移动和不完整目录都不能授权移除其他设备的记录。
pub(crate) fn synced_trash(path: &str, raw: &str, now: i64) -> String {
    use sha2::{Digest, Sha256};
    let (parent, name) = path.rsplit_once('/').map_or((String::new(), path),
        |(dir, name)| (format!("{dir}/"), name));
    let nonce = uuid::Uuid::new_v4().simple().to_string();
    let hash = format!("{:x}", Sha256::digest(rebase(raw, &format!(".magpieclip-trash/{path}"))));
    format!(".magpieclip-trash/{parent}{now}-de1e7e01{}-{}-{name}", &nonce[8..], &hash[..16])
}

pub(crate) fn matches_trash(file: &str, path: &str, hash: &str) -> bool {
    let Some(suffix) = file.strip_prefix(".magpieclip-trash/") else { return false };
    let (dir, name) = path.rsplit_once('/').unwrap_or(("", path));
    let (folder, leaf) = suffix.rsplit_once('/').unwrap_or(("", suffix));
    let mut parts = leaf.splitn(4, '-');
    let time = parts.next().and_then(|s| s.parse::<i64>().ok()).unwrap_or(0);
    let nonce = parts.next().unwrap_or_default();
    dir == folder && time > 0 && nonce.len() == 32 && nonce.starts_with("de1e7e01")
        && nonce.bytes().all(|b| b.is_ascii_hexdigit())
        && parts.next() == hash.get(..16) && parts.next() == Some(name)
}
