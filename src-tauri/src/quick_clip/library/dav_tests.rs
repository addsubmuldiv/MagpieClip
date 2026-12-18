use super::*;
use crate::quick_clip::{
    dav::Dav,
    locations::{Mode, Preferences},
};
use std::{
    io::{BufRead, BufReader, Read, Write},
    net::{TcpListener, TcpStream},
    time::Duration,
};

pub(super) const NOTE: &str = "\u{feff}---\r\ntags: [\"研究\"]\r\n---\r\n正文\r\n";
const OTHER: &str = "另一台设备刚刚创建的笔记";

// 只模拟一个文件。第二次创建时在最后一次查重与写入之间插入另一台电脑的写入。
pub(super) fn serve(listener: TcpListener) -> (Option<String>, usize, usize) {
    let mut file = None::<String>;
    let mut puts = 0;
    let mut deletes = 0;
    for socket in listener.incoming() {
        let mut stream = socket.unwrap();
        stream
            .set_read_timeout(Some(Duration::from_secs(5)))
            .unwrap();
        let mut reader = BufReader::new(&stream);
        let mut first = String::new();
        if reader.read_line(&mut first).unwrap() == 0 {
            break;
        }
        let mut fields = first.split_whitespace();
        let method = fields.next().unwrap();
        let path = fields.next().unwrap();
        let mut headers = String::new();
        while !headers.ends_with("\r\n\r\n") {
            assert!(reader.read_line(&mut headers).unwrap() > 0)
        }
        let headers = headers.to_lowercase();
        let len = headers
            .lines()
            .find_map(|s| s.strip_prefix("content-length: "))
            .unwrap_or("0")
            .parse()
            .unwrap();
        let mut data = vec![0; len];
        reader.read_exact(&mut data).unwrap();
        let (status, body) = match (method, path) {
            ("PROPFIND", "/notes/" | "/notes/note.md") => {
                let entry = if file.is_some() {
                    r#"<response><href>/notes/note.md</href><propstat><prop><resourcetype/></prop><status>HTTP/1.1 200 OK</status></propstat></response>"#
                } else {
                    ""
                };
                (
                    207,
                    format!(r#"<multistatus xmlns="DAV:">{entry}</multistatus>"#),
                )
            }
            ("GET", "/notes/note.md") => match &file {
                Some(raw) => (200, raw.clone()),
                None => (404, String::new()),
            },
            ("PUT", "/notes/note.md") => {
                assert!(headers.contains("if-none-match: *"));
                assert_eq!(data, NOTE.as_bytes());
                puts += 1;
                if puts == 2 {
                    file = Some(OTHER.into());
                }
                if file.is_some() {
                    (412, String::new())
                } else {
                    file = Some(String::from_utf8(data).unwrap());
                    (201, String::new())
                }
            }
            ("DELETE", "/notes/note.md") => {
                assert!(headers.contains("if-match: \"v1\""));
                assert_eq!(file.take().as_deref(), Some(NOTE));
                deletes += 1;
                (204, String::new())
            }
            _ => panic!("unexpected request: {first}"),
        };
        write!(stream,"HTTP/1.1 {status} Test\r\nContent-Length: {}\r\nETag: \"v1\"\r\nConnection: close\r\n\r\n{body}",body.len()).unwrap();
    }
    (file, puts, deletes)
}

fn note(id: &str) -> Vec<Item> {
    vec![Item {
        name: id.into(),
        version: version(NOTE),
        raw: None,
    }]
}

#[test]
fn move_roundtrip_and_concurrent_destination_create() {
    let tmp = tempfile::tempdir().unwrap();
    let path = tmp.path().join("note.md");
    fs::write(&path, NOTE).unwrap();
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let addr = listener.local_addr().unwrap();
    let peer = std::thread::spawn(move || serve(listener));
    tauri::async_runtime::block_on(async {
        let loc = Locations {
            prefs: Preferences {
                mode: Mode::LocalFirst,
                ..Default::default()
            },
            local: tmp.path().to_owned(),
            nas: Some(Dav::mock(format!("http://{addr}/notes/").parse().unwrap())),
        };
        apply(&loc, "move", note("local:note.md"), "nas:", None)
            .await
            .unwrap();
        assert!(!path.exists());
        assert_eq!(loc.remote().unwrap().read("note.md").await.unwrap().0, NOTE);

        apply(&loc, "move", note("nas:note.md"), "local:", None)
            .await
            .unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), NOTE);
        assert!(loc.remote().unwrap().entries("").await.unwrap().is_empty());

        assert!(apply(&loc, "move", note("local:note.md"), "nas:", None)
            .await
            .is_err());
        assert_eq!(fs::read_to_string(&path).unwrap(), NOTE);
        assert_eq!(
            loc.remote().unwrap().read("note.md").await.unwrap().0,
            OTHER
        );
    });
    drop(TcpStream::connect(addr).unwrap());
    assert_eq!(peer.join().unwrap(), (Some(OTHER.into()), 2, 1));
}
