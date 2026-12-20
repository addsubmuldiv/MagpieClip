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
    // 广播返回的字段永远不能代替用户确认。只有内置根证书验证成功才可跳过确认。
    #[serde(skip_deserializing)]
    pub(super) verified: bool,
    #[serde(skip_serializing)]
    nonce: String,
}

pub(super) fn fingerprint(ca: &str) -> Result<String, String> {
    if ca == PUBLIC {
        return Ok(PUBLIC.into());
    }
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
    if item.ca == PUBLIC
        || sender.ip() != ip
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

// 只有用户手动输入的 HTTPS 地址可以使用公共根证书。广播永远走独立的指纹校验。
const PUBLIC: &str = "@https";
// 仅专用客户端在编译时带入网关域名和 DER 格式的公开根证书。映射端口由用户选择。
// 不能从服务器响应、局域网广播或网页参数中决定信任哪张公网证书。
fn gateway_root(url: &Url) -> Option<&'static str> {
    let host = option_env!("MAGPIE_GATEWAY_HOST")?;
    if host.is_empty() || url.domain() != Some(host) {
        return None;
    }
    Some(option_env!("MAGPIE_GATEWAY_CA").unwrap_or(""))
}

pub(super) fn valid_service(address: &str, ca: &str) -> bool {
    let Ok(url) = endpoint(address) else {
        return false;
    };
    if url.path() != "/library/" || url.port() == Some(0) || url.as_str() != address {
        return false;
    }
    if let Some(root) = gateway_root(&url) {
        return ca == root && ca != PUBLIC && !ca.is_empty();
    }
    ca == PUBLIC || server_ip(address).is_some()
}

fn public_address(host: &str) -> Result<String, String> {
    let invalid = "请填写 HTTPS 服务器地址，例如 https://notes.example.com";
    if !host.starts_with("https://")
        || host.starts_with("https:///")
        || host.contains(['@', ' ', '\\'])
    {
        return Err(invalid.into());
    }
    let base = host.strip_suffix('/').unwrap_or(host);
    let value = if base.ends_with("/library") {
        format!("{base}/")
    } else {
        format!("{base}/library/")
    };
    let url = endpoint(&value)?;
    if url.path() != "/library/" || url.port() == Some(0) {
        return Err(invalid.into());
    }
    Ok(url.to_string())
}

pub(super) async fn lookup(host: &str) -> Result<Option<Service>, String> {
    if host.is_empty() || host.parse::<Ipv4Addr>().is_ok_and(local) {
        return Ok(None);
    }
    let address = public_address(host)?;
    let error = "无法验证服务器，请检查 HTTPS 地址、证书及知识库服务。";
    let url = endpoint(&address)?;
    let root = gateway_root(&url);
    let ca = root.unwrap_or(PUBLIC);
    if !valid_service(&address, ca) {
        return Err(error.into());
    }
    let response = client(ca)?
        .get(url.join("/health").unwrap())
        .send()
        .await
        .map_err(|_| error)?;
    if response.status().as_u16() != 200 {
        return Err(error.into());
    }
    Ok(Some(Service {
        name: "HTTPS".into(),
        address,
        ca: ca.into(),
        fingerprint: fingerprint(ca)?,
        verified: root.is_some(),
        nonce: String::new(),
    }))
}

// 只替换域名解析，使用正式证书和域名校验，便于端口转发前验证本机部署。
#[cfg(test)]
pub(crate) async fn check_gateway() {
    let host = option_env!("MAGPIE_GATEWAY_HOST").unwrap();
    let socket: SocketAddr = std::env::var("MAGPIE_TEST_GATEWAY_SOCKET")
        .unwrap()
        .parse()
        .unwrap();
    assert!(matches!(socket.ip(), std::net::IpAddr::V4(ip) if local(ip)));
    let url =
        endpoint(&public_address(&format!("https://{host}:{}", socket.port())).unwrap()).unwrap();
    let ca = gateway_root(&url).unwrap();
    let http = client_builder(ca)
        .unwrap()
        .resolve(host, socket)
        .build()
        .unwrap();
    for (path, status) in [
        ("/health", 200),
        ("/v1/register", 200),
        ("/v1/admin", 404),
        ("/v1/pair", 404),
        ("/library/", 401),
    ] {
        let reply = http.get(url.join(path).unwrap()).send().await.unwrap();
        assert_eq!(reply.status().as_u16(), status);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn discovery_cannot_claim_automatic_trust() {
        let packet = br#"{"address":"https://192.168.5.2:17643/library/","nonce":"n","name":"LAN","ca":"YWJj","verified":true}"#;
        assert!(
            !parse(packet, "192.168.5.2:17644".parse().unwrap(), "n")
                .unwrap()
                .verified
        );
    }

    #[test]
    fn configured_gateway_is_limited_to_one_host() {
        let Some(host) = option_env!("MAGPIE_GATEWAY_HOST") else {
            return;
        };
        let ca = option_env!("MAGPIE_GATEWAY_CA").unwrap();
        client(ca).unwrap();
        for port in [8443, 26443] {
            let url = public_address(&format!("https://{host}:{port}")).unwrap();
            assert!(valid_service(&url, ca));
            assert!(!valid_service(&url, PUBLIC));
            assert!(!valid_service(&url, "YWJj"));
            assert!(!valid_service(
                &format!("https://{host}.example.org:{port}/library/"),
                ca
            ));
        }
    }

    #[test]
    fn explicit_https_only() {
        let base = public_address("https://notes.example.com:8443").unwrap();
        assert_eq!(base, "https://notes.example.com:8443/library/");
        assert!(valid_service(&base, PUBLIC));
        assert!(!valid_service(&base, "YWJj"));
        assert!(valid_service(
            &public_address("https://203.0.113.5/library/").unwrap(),
            PUBLIC
        ));
        for bad in [
            "http://example.com",
            "https://a:b@host",
            "https://a/b",
            "https://a/../",
            "https://a?x",
            "https://a#x",
            "https://a:0",
            "https:///host",
        ] {
            assert!(public_address(bad).is_err(), "{bad}");
        }
        let fake = br#"{"address":"https://192.168.5.2:17643/library/","nonce":"token","name":"NAS","ca":"@https"}"#;
        assert!(parse(fake, "192.168.5.2:17644".parse().unwrap(), "token").is_none());
        client(PUBLIC).unwrap();
    }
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
    client_builder(ca)?
        .build()
        .map_err(|_| "服务证书无效，请重新连接。".into())
}

fn client_builder(ca: &str) -> Result<reqwest::ClientBuilder, String> {
    let builder = Client::builder().use_rustls_tls();
    let builder = if ca == PUBLIC {
        builder
    } else {
        let cert = Certificate::from_der(
            &STANDARD
                .decode(ca)
                .map_err(|_| "服务证书无效，请重新连接。")?,
        )
        .map_err(|_| "服务证书无效，请重新连接。")?;
        builder
            .tls_built_in_root_certs(false)
            .add_root_certificate(cert)
    };
    Ok(builder
        .no_proxy()
        .https_only(true)
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(5))
        .timeout(Duration::from_secs(15)))
}

// 两端核对服务器身份后才查询注册状态。旧服务没有此接口，仍可照常登录。
pub(super) async fn registration_status(
    address: &str,
    ca: &str,
    pin: &str,
) -> Result<bool, String> {
    if ca.len() > 4096 || !valid_service(address, ca) || fingerprint(ca)? != pin {
        return Err("服务器身份已变化，请重新核对。".into());
    }
    let error = "无法查询注册状态，请稍后刷新。";
    let mut res = client(ca)?
        .get(endpoint(address)?.join("/v1/register").unwrap())
        .send()
        .await
        .map_err(|_| error)?;
    match res.status().as_u16() {
        200 => {}
        401 | 403 | 404 | 405 => return Ok(false),
        _ => return Err(error.into()),
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = res.chunk().await.map_err(|_| error)? {
        if bytes.len() + chunk.len() > 1024 {
            return Err(error.into());
        }
        bytes.extend_from_slice(&chunk);
    }
    #[derive(Deserialize)]
    struct Policy {
        open: bool,
    }
    Ok(serde_json::from_slice::<Policy>(&bytes)
        .map_err(|_| error)?
        .open)
}

pub(super) async fn sign_in(
    http: &Client,
    address: &str,
    user: &str,
    password: &str,
    label: &str,
    register: bool,
) -> Result<reqwest::Response, String> {
    let route = if register {
        "/v1/register"
    } else {
        "/v1/login"
    };
    let res = http
        .post(endpoint(address)?.join(route).unwrap())
        .json(&serde_json::json!({"user":user,"password":password,"label":label}))
        .send()
        .await
        .map_err(|_| {
            if register {
                "无法确认注册结果，请检查网络后尝试登录。"
            } else {
                "无法安全连接 NAS，请检查网络和服务器地址。"
            }
        })?;
    match res.status().as_u16() {
        201 => Ok(res),
        403 if register => Err("注册已关闭，请联系管理员。".into()),
        409 if register => Err("账号 ID 已被使用，请换一个或直接登录。".into()),
        401 | 403 => Err("请核对账号 ID 和密码。库主使用 owner。".into()),
        429 | 503 => Err("尝试次数过多，请稍后再试。".into()),
        400 => Err("请检查账号 ID、设备名称和密码。".into()),
        _ => Err("未能连接个人库，请确认 NAS 服务版本后重试。".into()),
    }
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
