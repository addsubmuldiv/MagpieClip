use super::*;
use crate::quick_clip::{
    dav::Dav,
    locations::{Mode, Preferences},
};
use std::{
    io::{BufRead, BufReader, Read, Write},
    net::{TcpListener, TcpStream},
    path::Path,
    time::Duration,
};

// 独立临时目录模拟 NAS，测试端可以检查真实字节并模拟另一设备删除附件。
pub(super) fn serve(listener: TcpListener, root: &Path) {
    for socket in listener.incoming() {
        let mut stream = socket.unwrap();
        stream
            .set_read_timeout(Some(Duration::from_secs(5)))
            .unwrap();
        let mut reader = BufReader::new(&stream);
        let mut request = String::new();
        if reader.read_line(&mut request).unwrap() == 0 {
            break;
        }
        let mut words = request.split_whitespace();
        let method = words.next().unwrap();
        let url = words.next().unwrap();
        let relative = url.strip_prefix("/notes/").unwrap().trim_end_matches('/');
        assert!(relative.is_empty() || valid_path(relative));
        let file = root.join(relative);
        let mut headers = String::new();
        while !headers.ends_with("\r\n\r\n") {
            assert!(reader.read_line(&mut headers).unwrap() > 0);
        }
        let headers = headers.to_lowercase();
        let size = headers
            .lines()
            .find_map(|s| s.strip_prefix("content-length: "))
            .unwrap_or("0")
            .parse()
            .unwrap();
        let mut data = vec![0; size];
        reader.read_exact(&mut data).unwrap();
        let (code, body) = match method {
            "PROPFIND" => {
                let mut xml = String::from("<multistatus xmlns=\"DAV:\">");
                for item in fs::read_dir(file).unwrap() {
                    let entry = item.unwrap();
                    let name = entry.file_name().into_string().unwrap();
                    let slash = if entry.path().is_dir() { "/" } else { "" };
                    xml.push_str(&format!(
                        "<response><href>{url}{name}{slash}</href></response>"
                    ));
                }
                xml.push_str("</multistatus>");
                (207, xml.into_bytes())
            }
            "MKCOL" => {
                fs::create_dir(file).unwrap();
                (201, vec![])
            }
            "GET" | "HEAD" if !file.exists() => (404, vec![]),
            "GET" => (200, fs::read(file).unwrap()),
            "HEAD" => (200, vec![]),
            "PUT" => {
                if file.exists() {
                    assert!(matches!(
                        relative,
                        "old.md" | ".magpieclip-research/schema.md"
                    ));
                    assert!(headers.contains("if-match: \"v1\""));
                } else {
                    assert!(headers.contains("if-none-match: *"));
                }
                fs::write(file, data).unwrap();
                (201, vec![])
            }
            _ => panic!("unexpected request: {request}"),
        };
        write!(stream,"HTTP/1.1 {code} Test\r\nContent-Length: {}\r\nETag: \"v1\"\r\nConnection: close\r\n\r\n",body.len()).unwrap();
        stream.write_all(&body).unwrap();
    }
}

#[test]
fn migrate_and_sync_binary_attachments_both_ways() {
    let tmp = tempfile::tempdir().unwrap();
    let nas = tmp.path().join("nas");
    fs::create_dir(&nas).unwrap();
    let old = "---\nimage: \"data:image/png;base64,iVBORw0KGgoA\"\n---\n## 摘录\n\nold\n";
    let png = b"\x89PNG\r\n\x1a\n\x00";
    let jpg = b"\xff\xd8\xff\x00";
    // 录音可能超过图片的 3 MiB 和 Markdown 的 4 MiB 上限。
    let from_phone = vec![0x42; 4 * 1024 * 1024 + 1];
    let from_pc = b"RIFF...WAVE...PC";
    let voice_down = format!("attachments/{:x}.m4a", Sha256::digest(&from_phone));
    let voice_up = format!("attachments/{:x}.wav", Sha256::digest(from_pc));
    let down = format!("attachments/{:x}.png", Sha256::digest(png));
    let up = format!("attachments/{:x}.jpg", Sha256::digest(jpg));
    fs::create_dir_all(nas.join("attachments")).unwrap();
    fs::write(nas.join(&voice_down), &from_phone).unwrap();
    let old = format!("{old}\n[原始录音]({voice_down})\n\n");
    fs::write(nas.join("old.md"), old).unwrap();
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let addr = listener.local_addr().unwrap();
    let root = nas.clone();
    let peer = std::thread::spawn(move || serve(listener, &root));
    let loc = Locations {
        prefs: Preferences {
            mode: Mode::LocalFirst,
            ..Default::default()
        },
        local: tmp.path().join("local"),
        nas: Some(Dav::mock(format!("http://{addr}/notes/").parse().unwrap())),
    };
    tauri::async_runtime::block_on(async {
        let mut listing = Listing {
            status: serde_json::Value::Null,
            dir: String::new(),
            rows: vec![],
            folders: vec![],
            skipped: 0,
            errors: vec![],
        };
        assert!(scan(&loc, true, &mut listing).await);
        assert!(listing.errors.is_empty(), "{:?}", listing.errors);
        let raw = fs::read_to_string(nas.join("old.md")).unwrap();
        assert!(!raw.contains("base64"));
        assert!(raw.contains(&format!("![MagpieClip]({down})")));
        assert_eq!(listing.rows[0].raw, raw);
        assert_eq!(fs::read(nas.join(&down)).unwrap(), png);
        assert!(raw.contains(&format!("[原始录音]({voice_down})\n![MagpieClip]")));
        fs::create_dir_all(loc.local.join("attachments")).unwrap();
        fs::write(loc.local.join(&up), jpg).unwrap();
        fs::write(loc.local.join(&voice_up), from_pc).unwrap();
        let upload = format!("new\n\n[原始录音]({voice_up})\n![MagpieClip]({up})\n");
        fs::write(loc.local.join("new.md"), &upload).unwrap();
        for n in [1, 0] {
            if n == 0 {
                fs::remove_file(loc.local.join(&down)).unwrap();
                fs::remove_file(nas.join(&up)).unwrap();
                fs::remove_file(loc.local.join(&voice_down)).unwrap();
                fs::remove_file(nas.join(&voice_up)).unwrap();
            }
            let report = sync::synchronize(&loc, |_, _| {}).await.unwrap();
            assert!(report.skipped.is_empty(), "{:?}", report.skipped);
            assert!(report.conflicts.is_empty());
            assert_eq!((report.downloaded, report.uploaded), (n, n));
            assert_eq!(fs::read_to_string(loc.local.join("old.md")).unwrap(), raw);
            assert_eq!(fs::read_to_string(nas.join("new.md")).unwrap(), upload);
            assert_eq!(fs::read(loc.local.join(&down)).unwrap(), png);
            assert_eq!(fs::read(nas.join(&up)).unwrap(), jpg);
            assert_eq!(fs::read(loc.local.join(&voice_down)).unwrap(), from_phone);
            assert_eq!(fs::read(nas.join(&voice_up)).unwrap(), from_pc);
        }
        let export = tempfile::tempdir().unwrap();
        let note = Note {
            nas: false,
            path: "old.md".into(),
            etag: String::new(),
            raw: attachments::rebase(&raw, "interviews/old.md"),
        };
        assert!(note.raw.contains("[原始录音](../attachments/"));
        attachments::export(&loc, &note, export.path(), "interview.md")
            .await
            .unwrap();
        assert_eq!(
            fs::read_to_string(export.path().join("interview.md")).unwrap(),
            raw
        );
        assert_eq!(
            fs::read(export.path().join(voice_down)).unwrap(),
            from_phone
        );
        assert_eq!(fs::read(export.path().join(down)).unwrap(), png);
    });
    drop(TcpStream::connect(addr).unwrap());
    peer.join().unwrap();
}

#[test]
fn audio_links_only_rebase_valid_trailing_recordings() {
    let hash = "a".repeat(64);
    let voice = format!("attachments/{hash}.m4a");
    let picture = format!("attachments/{hash}.jpg");
    let data = format!(
        "[原始录音](attachments/{hash}.wav)\r\n正文\r\n[原始录音]({voice})\r\n![MagpieClip]({picture})\r\n"
    );
    let moved = attachments::rebase(&data, "one/two/n.md");
    assert!(moved.starts_with(&format!("[原始录音](attachments/{hash}.wav)")));
    assert!(moved.contains(&format!("[原始录音](../../{voice})\r\n")));
    assert_eq!(attachments::rebase(&moved, "n.md"), data);
    assert_eq!(attachments::links(&moved).len(), 2);
    for bad in [
        format!("![MagpieClip]({voice})"),
        format!("[原始录音]({picture})"),
        format!("[原始录音](https://example.org/{voice})"),
        format!("[原始录音](attachments/../{voice})"),
        format!("[原始录音]({voice}.exe)"),
    ] {
        assert!(attachments::links(&bad).is_empty());
    }
}
