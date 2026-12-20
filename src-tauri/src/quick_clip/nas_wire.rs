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
    let url = endpoint(address).ok()?;
    let ip: Ipv4Addr = url.host_str()?.parse().ok()?;
    (local(ip) && url.path() == "/library/" && url.port() != Some(0)).then_some(ip)
}

fn parse(bytes: &[u8], sender: SocketAddr, nonce: &str) -> Option<Service> {
    let mut item: Service = serde_json::from_slice(bytes).ok()?;
    let ip = server_ip(&item.address)?;
    if sender.ip() != ip
        || sender.port() != 17644
        || item.nonce != nonce
        || item.name.is_empty()
        || item.name.len() > 180
        || item.name.chars().any(char::is_control)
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
        host.parse::<Ipv4Addr>()
            .ok()
            .filter(|ip| local(*ip))
            .ok_or("请输入 NAS 的局域网 IPv4 地址。")?
    };
    let error = "无法搜索 NAS，请检查局域网权限或手动输入地址。";
    let socket = UdpSocket::bind((Ipv4Addr::UNSPECIFIED, 0)).map_err(|_| error)?;
    if host.is_empty() {
        socket.set_broadcast(true).map_err(|_| error)?;
    }
    let nonce = uuid::Uuid::new_v4().simple().to_string();
    let query = format!("MagpieClip/1? {nonce}");
    let mut found = Vec::new();
    let mut buf = [0; 1401];
    for _ in 0..2 {
        socket
            .send_to(query.as_bytes(), (target, 17644))
            .map_err(|_| error)?;
        let deadline = Instant::now() + Duration::from_millis(750);
        while let Some(remaining) = deadline.checked_duration_since(Instant::now()) {
            if remaining.is_zero() {
                break;
            }
            socket
                .set_read_timeout(Some(remaining))
                .map_err(|_| error)?;
            let Ok((len, peer)) = socket.recv_from(&mut buf) else {
                break;
            };
            if len > 1400 || (!host.is_empty() && peer.ip() != target) {
                continue;
            }
            if let Some(item) = parse(&buf[..len], peer, &nonce) {
                if !found
                    .iter()
                    .any(|s: &Service| s.address == item.address && s.ca == item.ca)
                {
                    found.push(item);
                }
                if !host.is_empty() || found.len() >= 32 {
                    return Ok(found);
                }
            }
        }
    }
    Ok(found)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn discovery_checks_return_address_and_request_id() {
        let packet = br#"{"address":"https://192.168.5.2:17643/library/","nonce":"token","name":"NAS","ca":"YWJj","fingerprint":"fake"}"#;
        let peer = "192.168.5.2:17644".parse().unwrap();
        assert_eq!(
            parse(packet, peer, "token").unwrap().fingerprint,
            fingerprint("YWJj").unwrap()
        );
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
        assert!(
            result.iter().any(|s| s.address == address),
            "按地址查找失败"
        );
        if !host.is_loopback() {
            let found = scan("").unwrap();
            assert!(
                found
                    .iter()
                    .any(|s| s.address == address && s.ca == result[0].ca),
                "广播查找失败"
            );
        }
    }
}

use percent_encoding::percent_decode_str;
use reqwest::{Certificate, Client, Url};
pub(super) fn endpoint(value: &str) -> Result<Url, String> {
    let raw = value.trim();
    let mut url = Url::parse(raw).map_err(|_| "请输入完整的 HTTPS 文件夹地址")?;
    if url.scheme() != "https"
        || url.host_str().is_none()
        || url.password().is_some()
        || !url.username().is_empty()
        || url.query().is_some()
        || url.fragment().is_some()
        || url.path() == "/"
        || raw.contains('\\')
        || raw.chars().any(char::is_control)
        || raw.split('/').any(|s| {
            let decoded = percent_decode_str(s).decode_utf8_lossy();
            matches!(decoded.as_ref(), "." | "..")
                || decoded.contains(['/', '\\'])
                || decoded.chars().any(char::is_control)
        })
    {
        return Err("请填写 NAS 上的 HTTPS 文件夹地址，账号与密码分开填写".into());
    }
    if !url.path().ends_with('/') {
        url.path_segments_mut().unwrap().push("");
    }
    Ok(url)
}

pub(super) fn is_device(user: &str) -> bool {
    user.len() == 36
        && user.starts_with("mc1_")
        && user
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'_' | b'-'))
}
pub(super) fn client(ca: &str) -> Result<Client, String> {
    let cert = Certificate::from_der(
        &STANDARD
            .decode(ca)
            .map_err(|_| "服务证书无效，请重新连接。")?,
    )
    .map_err(|_| "服务证书无效，请重新连接。")?;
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
        .map_err(|_| "服务证书无效，请重新连接。".into())
}

// 缺失不代表删除授权。两端都按上次一致的版本判断能否自动合并。
#[derive(Debug, PartialEq)]
pub(crate) enum Plan {
    Equal,
    Upload,
    Download,
    Conflict,
}
pub(crate) fn plan(base: Option<&str>, local: Option<&str>, nas: Option<&str>) -> Plan {
    if local == nas {
        Plan::Equal
    } else if nas == base && local.is_some() {
        Plan::Upload
    } else if local == base && nas.is_some() {
        Plan::Download
    } else {
        Plan::Conflict
    }
}
