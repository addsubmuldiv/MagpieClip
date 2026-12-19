//! 广播仅用于取得候选地址和公开证书。确认指纹前不建立登录请求，
//! 返回地址必须与同一条 UDP 消息的源地址一致。
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    net::{Ipv4Addr, SocketAddr, UdpSocket},
    time::{Duration, Instant},
};

#[derive(Deserialize, Serialize)]
pub struct Service {
    pub(super) name: String,
    pub(super) address: String,
    pub(super) ca: String,
    #[serde(skip_deserializing)]
    pub(super) fingerprint: String,
    #[serde(skip_serializing)]
    nonce: String,
}

pub(super) fn fingerprint(ca: &str) -> Result<String, String> {
    let bytes = STANDARD.decode(ca).map_err(|_| "无法读取服务器证书")?;
    Ok(format!("{:X}", Sha256::digest(bytes)))
}

fn local(ip: Ipv4Addr) -> bool {
    ip.is_private() || ip.is_loopback() || ip.is_link_local()
}

pub(super) fn server_ip(address: &str) -> Option<Ipv4Addr> {
    let url = super::dav::endpoint(address).ok()?;
    let ip: Ipv4Addr = url.host_str()?.parse().ok()?;
    (local(ip) && url.path() == "/library/" && url.port() != Some(0)).then_some(ip)
}

fn parse(bytes: &[u8], sender: SocketAddr, nonce: &str) -> Option<Service> {
    let mut item: Service = serde_json::from_slice(bytes).ok()?;
    let ip = server_ip(&item.address)?;
    if sender.ip() != ip || sender.port() != 17644 || item.nonce != nonce
        || item.name.is_empty() || item.name.len() > 180 || item.name.chars().any(char::is_control)
    {
        return None;
    }
    item.fingerprint = fingerprint(&item.ca).ok()?;
    Some(item)
}

pub(super) fn scan(host: &str) -> Result<Vec<Service>, String> {
    let target = if host.is_empty() {
        Ipv4Addr::BROADCAST
    } else {
        host.parse::<Ipv4Addr>().ok().filter(|ip| local(*ip))
            .ok_or("请输入 NAS 的局域网 IPv4 地址。")?
    };
    let error = "无法搜索 NAS，请检查局域网权限或手动输入地址。";
    let socket = UdpSocket::bind((Ipv4Addr::UNSPECIFIED, 0)).map_err(|_| error)?;
    socket.set_broadcast(true).map_err(|_| error)?;
    let nonce = uuid::Uuid::new_v4().simple().to_string();
    let query = format!("MagpieClip/1? {nonce}");
    let mut found = Vec::new();
    let mut buf = [0; 1401];
    for _ in 0..2 {
        socket.send_to(query.as_bytes(), (target, 17644)).map_err(|_| error)?;
        let deadline = Instant::now() + Duration::from_millis(750);
        while let Some(remaining) = deadline.checked_duration_since(Instant::now()) {
            if remaining.is_zero() { break; }
            socket.set_read_timeout(Some(remaining)).map_err(|_| error)?;
            let Ok((len, peer)) = socket.recv_from(&mut buf) else { break };
            if len > 1400 || (!host.is_empty() && peer.ip() != target) { continue; }
            if let Some(item) = parse(&buf[..len], peer, &nonce) {
                if !found.iter().any(|s: &Service| s.address == item.address && s.ca == item.ca) {
                    found.push(item);
                }
                if !host.is_empty() || found.len() >= 32 { return Ok(found); }
            }
        }
    }
    Ok(found)
}

#[tauri::command]
pub async fn discover_services(window: tauri::WebviewWindow, host: String) -> Result<Vec<Service>, String> {
    super::locations::check_settings(&window)?;
    tauri::async_runtime::spawn_blocking(move || scan(host.trim())).await
        .map_err(|_| "搜索失败，请重试。")?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn discovery_checks_return_address_and_request_id() {
        let packet = br#"{"address":"https://192.168.5.2:17643/library/","nonce":"token","name":"NAS","ca":"YWJj","fingerprint":"fake"}"#;
        let peer = "192.168.5.2:17644".parse().unwrap();
        assert_eq!(parse(packet, peer, "token").unwrap().fingerprint, fingerprint("YWJj").unwrap());
        assert!(parse(packet, peer, "stale").is_none());
        assert!(parse(packet, "192.168.5.3:17644".parse().unwrap(), "token").is_none());
        assert!(server_ip("https://example.org/library/").is_none());
        assert!(server_ip("http://192.168.5.2/library/").is_none());
    }

    #[test]
    #[ignore = "仅使用本机局域网查找已部署的服务，不发送登录信息"]
    fn live_discovery() {
        let address = std::env::var("MAGPIE_TEST_ADDRESS").unwrap();
        let host = server_ip(&address).unwrap();
        let result = scan(&host.to_string()).unwrap();
        assert!(result.iter().any(|s| s.address == address), "按地址查找失败");
        if !host.is_loopback() {
            let found = scan("").unwrap();
            assert!(found.iter().any(|s| s.address == address && s.ca == result[0].ca), "广播查找失败");
        }
    }
}
