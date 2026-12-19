//! 设备票据只用于一次配对。服务的独立 CA 只在此连接受信任，不修改系统信任库。
//! WebDAV 仍然走原有 HTTPS 校验。设备令牌和对应信任根一起存入系统凭据库。
use super::{
    dav::{endpoint, Dav},
    locations,
};
use base64::{
    engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD},
    Engine,
};
use reqwest::{Certificate, Client};
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::time::Duration;
use tauri::{AppHandle, WebviewWindow};

#[derive(Deserialize)]
struct Ticket {
    address: String,
    ca: String,
    code: String,
}
#[derive(Deserialize)]
struct Device {
    id: String,
    token: String,
}
const INVALID: &str = "配对码无效，请在 NAS 上重新生成。";
const VAULT: &str = "无法使用系统凭据库，请解锁后重新配对。";
pub(super) fn is_device(user: &str) -> bool {
    user.len() == 36
        && user.starts_with("mc1_")
        && user
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'_' | b'-'))
}
fn client(ca: &str) -> Result<Client, String> {
    let cert =
        Certificate::from_der(&STANDARD.decode(ca).map_err(|_| INVALID)?).map_err(|_| INVALID)?;
    Client::builder()
        .use_rustls_tls()
        .tls_built_in_root_certs(false)
        .add_root_certificate(cert)
        .no_proxy()
        .https_only(true)
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(5))
        .timeout(Duration::from_secs(15))
        .build()
        .map_err(|_| INVALID.into())
}

#[cfg(any(windows, target_os = "macos"))]
fn vault(address: &str, id: &str) -> Result<keyring::Entry, String> {
    let key = format!("{:x}", Sha256::digest(format!("{address}\0{id}")));
    keyring::Entry::new("MagpieClip NAS", &key).map_err(|_| VAULT.into())
}
#[cfg(any(windows, target_os = "macos"))]
pub(super) fn restore(address: &str, id: &str) -> Result<Dav, String> {
    let raw = vault(address, id)?.get_password().map_err(|_| VAULT)?;
    let (ca, token) = raw.split_once(':').ok_or(VAULT)?;
    Dav::paired(client(ca)?, address, id, token)
}
#[cfg(not(any(windows, target_os = "macos")))]
pub(super) fn restore(_: &str, _: &str) -> Result<Dav, String> {
    Err(VAULT.into())
}

pub(super) async fn pair(ticket: &str, address: &str) -> Result<(String, Dav), String> {
    if ticket.len() > 4096 {
        return Err(INVALID.into());
    }
    let bytes = URL_SAFE_NO_PAD
        .decode(ticket.trim().strip_prefix("mc1.").ok_or(INVALID)?)
        .map_err(|_| INVALID)?;
    let t: Ticket = serde_json::from_slice(&bytes).map_err(|_| INVALID)?;
    let base = endpoint(&t.address)?;
    if base.as_str() != address || base.path() != "/library/" {
        return Err(INVALID.into());
    }
    let client = client(&t.ca)?;
    let reply = client
        .post(base.join("/v1/pair").unwrap())
        .json(&serde_json::json!({"code":t.code}))
        .send()
        .await
        .map_err(|_| "无法连接知识服务，请检查网络、服务器地址和证书。")?;
    if reply.status().as_u16() != 201 {
        return Err("配对码已使用或过期，请重新生成。".into());
    }
    let d: Device = reply.json().await.map_err(|_| INVALID)?;
    if !is_device(&d.id) || d.token.len() != 32 {
        return Err(INVALID.into());
    }
    let dav = Dav::paired(client, address, &d.id, &d.token)?;
    dav.list().await?;
    #[cfg(any(windows, target_os = "macos"))]
    vault(address, &d.id)?
        .set_password(&format!("{}:{}", t.ca, d.token))
        .map_err(|_| VAULT)?;
    Ok((d.id, dav))
}

#[tauri::command]
pub async fn service_analyze(
    app: AppHandle, window: WebviewWindow, identity: String, name: String, version: String, cross: bool,
) -> Result<bool,String> {
    locations::check(&window)?;
    let loc=locations::current(&app)?;
    let path=name.strip_prefix("nas:").ok_or("请选择共享库的摘录")?;
    if identity!=loc.identity()||!loc.remote()?.is_service()||!super::library::valid_path(path) {
        return Err("知识库已变化，请刷新".into());
    }
    loc.remote()?.analyze(path,&version,cross).await
}

#[tauri::command]
pub async fn service_tasks(
    app: AppHandle,
    window: WebviewWindow,
    identity: String,
    action: String,
    id: Option<String>,
) -> Result<serde_json::Value, String> {
    locations::check_settings(&window)?;
    let loc = locations::current(&app)?;
    if loc.identity() != identity
        || loc.prefs.mode == locations::Mode::Local
        || !is_device(&loc.prefs.user)
    {
        return Err("请先连接知识服务。".into());
    }
    if !matches!(
        action.as_str(),
        "list" | "pause" | "resume" | "cancel" | "retry"
    ) {
        return Err("无效操作".into());
    }
    loc.remote()?.tasks(&action, id).await
}

pub(super) fn clip_id(raw: &str) -> Option<String> {
    let id = raw
        .strip_prefix("---\n")?
        .split_once("\n---")?
        .0
        .lines()
        .find_map(|s| s.strip_prefix("magpieId: "))?;
    let text: String = serde_json::from_str(id).ok()?;
    Some(uuid::Uuid::parse_str(&text).ok()?.simple().to_string())
}
pub(super) fn filename(dav: &Dav, raw: &str) -> Option<String> {
    if !dav.is_service() {
        return None;
    }
    clip_id(raw).map(|id| format!("clip-{id}.md"))
}
#[cfg(all(test, any(windows, target_os = "macos")))]
mod tests {
    use super::*;

    #[test]
    fn clip_identity() {
        assert_eq!(
            clip_id("---\nmagpieId: \"aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee\"\n---\n"),
            Some("aaaaaaaabbbbccccddddeeeeeeeeeeee".to_string())
        );
        assert!(clip_id("magpieId: \"../../x\"").is_none());
    }

    #[test]
    #[ignore = "使用回环地址的全新空测试库，模拟两台桌面离线编辑后同步研究数据"]
    fn live_research_sync() {
        let ticket = std::fs::read_to_string(std::env::var("MAGPIE_TEST_TICKET").unwrap()).unwrap();
        let address = std::env::var("MAGPIE_TEST_ADDRESS").unwrap();
        assert_eq!(endpoint(&address).unwrap().host_str(), Some("127.0.0.1"));
        tauri::async_runtime::block_on(async {
            let (id, dav) = pair(&ticket, &address).await.unwrap();
            vault(&address, &id).unwrap().delete_credential().unwrap();
            assert!(!dav.manages_research());
            crate::quick_clip::library::research_sync::roundtrip(dav).await;
        });
    }

    #[test]
    #[ignore = "使用独立测试库的一次性配对码文件，写入一条测试摘录"]
    fn live_pair() {
        let ticket = std::fs::read_to_string(std::env::var("MAGPIE_TEST_TICKET").unwrap()).unwrap();
        let address = std::env::var("MAGPIE_TEST_ADDRESS").unwrap();
        tauri::async_runtime::block_on(async {
            let (id, dav) = pair(&ticket, &address).await.unwrap();
            let recovered = restore(&address, &id).unwrap();
            vault(&address, &id).unwrap().delete_credential().unwrap();
            assert!(pair(&ticket, &address).await.is_err());
            let raw = format!(
                "---\nmagpieId: \"{}\"\n---\n\n多智能体的并行任务需要等待最慢的任务。",
                uuid::Uuid::new_v4()
            );
            let name = filename(&dav, &raw).unwrap();
            for conn in [&dav, &recovered] {
                conn.put_clip(&name, &raw, (false, false)).await.unwrap();
            }
            assert!(recovered.list().await.unwrap().contains(&name));
            let (text, tag, _) = dav.read(&name).await.unwrap();
            assert_eq!(text, raw);
            assert!(dav.put(&name, "冲突", Some("\"stale\"")).await.is_err());
            assert!(dav.tasks("list", None).await.is_ok());
            dav.delete(&name, &tag).await.unwrap();
        });
    }
}
