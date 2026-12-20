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
