//! 设备票据只用于一次配对。服务的独立 CA 只在此连接受信任，不修改系统信任库。
//! WebDAV 仍然走原有 HTTPS 校验。设备令牌和对应信任根一起存入系统凭据库。
use super::{
    dav::{endpoint, Dav},
    locations,
};
use base64::{
    engine::general_purpose::URL_SAFE_NO_PAD,
    Engine,
};
use serde::{Deserialize,Serialize};
use sha2::{Digest, Sha256};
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
    user: Option<Account>,
}

#[derive(Deserialize,Serialize)]
pub struct Account {
    pub(super) id: String,
    name: String,
}
#[derive(Deserialize,Serialize)]
pub struct Library {
    pub(super) id: String,
    pub(super) name: String,
    kind: String,
    #[serde(default)]
    readonly: bool,
}
#[derive(Deserialize,Serialize)]
pub struct Catalog {
    pub(super) user: Account,
    pub(super) libraries: Vec<Library>,
    #[serde(default, rename = "canAdmin")]
    can_admin: bool,
}
pub(super) fn valid_library(id:&str)->bool{
    id=="personal" || (id.starts_with("s_") && (3..=64).contains(&id.len())
        && id.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b,b'_'|b'-')))
}
impl Catalog {
    pub(super) fn validate(&self)->Result<(),String>{
        let mut ids=std::collections::HashSet::new();
        for lib in &self.libraries{
            let expected=if lib.id=="personal" {"private"} else {"shared"};
            if !valid_library(&lib.id) || !ids.insert(lib.id.as_str()) || lib.kind!=expected
                || lib.name.trim().is_empty() || lib.name.chars().any(char::is_control){
                return Err("知识库列表无效。".into());
            }
        }
        if !ids.contains("personal") {return Err("找不到个人知识库。".into());}
        Ok(())
    }
}
const INVALID: &str = "配对码无效，请在 NAS 上重新生成。";
const VAULT: &str = "无法使用系统凭据库，请解锁后重新配对。";
pub(super) use super::nas_wire::is_device;
use super::nas_wire::client;

#[cfg(any(windows, target_os = "macos"))]
fn vault(address: &str, id: &str) -> Result<keyring::Entry, String> {
    let key = format!("{:x}", Sha256::digest(format!("{address}\0{id}")));
    keyring::Entry::new("MagpieClip NAS", &key).map_err(|_| VAULT.into())
}
#[cfg(any(windows, target_os = "macos"))]
pub(super) fn restore(address: &str, id: &str) -> Result<Dav, String> {
    let raw = vault(address, id)?.get_password().map_err(|_| VAULT)?;
    let (ca, token) = raw.split_once(':').ok_or(VAULT)?;
    if !super::nas_wire::valid_service(address, ca) {
        return Err("服务器身份已变化，请重新连接。".into());
    }
    Dav::paired(client(ca)?, address, id, token)
}
#[cfg(not(any(windows, target_os = "macos")))]
pub(super) fn restore(_: &str, _: &str) -> Result<Dav, String> {
    Err(VAULT.into())
}

pub(super) async fn pair(ticket: &str, address: &str) -> Result<(String, Dav, String), String> {
    if ticket.len() > 4096 {
        return Err(INVALID.into());
    }
    let ticket=ticket.trim();
    let member=ticket.starts_with("mc2.");
    let bytes = URL_SAFE_NO_PAD
        .decode(ticket.strip_prefix(if member {"mc2."}else{"mc1."}).ok_or(INVALID)?)
        .map_err(|_| INVALID)?;
    let t: Ticket = serde_json::from_slice(&bytes).map_err(|_| INVALID)?;
    let base = endpoint(&t.address)?;
    if base.as_str() != address || base.path() != "/library/" {
        return Err(INVALID.into());
    }
    let client = client(&t.ca)?;
    let reply = client
        .post(base.join("/v1/pair").unwrap())
        .json(&serde_json::json!({"code":t.code,"version":if member {2}else{1}}))
        .send()
        .await
        .map_err(|_| "无法连接知识服务，请检查网络、服务器地址和证书。")?;
    if reply.status().as_u16() != 201 {
        return Err("配对码已使用或过期，请重新生成。".into());
    }
    let d: Device = reply.json().await.map_err(|_| INVALID)?;
    // 配对码只携带临时授权，实际账号必须以来自已验证服务的响应为准。
    let account=d.user.map(|u|u.id).unwrap_or_else(||"owner".to_string());
    if !is_device(&d.id) || d.token.len() != 32 || account.is_empty() || (account!="owner")!=member {
        return Err(INVALID.into());
    }
    let dav = Dav::paired(client, address, &d.id, &d.token)?;
    dav.list().await?;
    #[cfg(any(windows, target_os = "macos"))]
    vault(address, &d.id)?
        .set_password(&format!("{}:{}", t.ca, d.token))
        .map_err(|_| VAULT)?;
    Ok((d.id, dav, account))
}

#[derive(Deserialize)]
pub struct Login {
    #[serde(default)]
    register: bool,
    user: String,
    label: String,
    ca: String,
    fingerprint: String,
}

pub(super) async fn login(
    input: Login,
    password: &str,
    address: &str,
) -> Result<(String, Dav, String, String), String> {
    if input.ca.len() > 4096 || !super::nas_wire::valid_service(address, &input.ca)
        || super::discovery::fingerprint(&input.ca)? != input.fingerprint
    {
        return Err("服务器身份已变化，请重新查找并核对指纹。".into());
    }
    let http = client(&input.ca).map_err(|_| "无法验证服务器，请重新查找 NAS。")?;
    let response = super::nas_wire::sign_in(&http,address,&input.user,password,&input.label,input.register).await?;
    let d: Device = response.json().await.map_err(|_| "无法读取登录结果。")?;
    if !is_device(&d.id) || d.token.len() != 32 || d.user.as_ref().map(|u| &u.id) != Some(&input.user) {
        return Err("登录结果与账号不一致。".into());
    }
    let dav = Dav::paired(http, address, &d.id, &d.token)?;
    let saved = async {
        dav.list().await?;
        #[cfg(any(windows, target_os = "macos"))]
        vault(address, &d.id)?.set_password(&format!("{}:{}", input.ca, d.token)).map_err(|_| VAULT)?;
        Ok::<(),String>(())
    }.await;
    if let Err(error) = saved {
        let _ = dav.account(&AccountRequest::Logout).await;
        return Err(error);
    }
    Ok((d.id, dav, input.user, input.fingerprint))
}

#[derive(Deserialize, Serialize)]
#[serde(tag = "action", rename_all = "camelCase", deny_unknown_fields)]
pub enum AccountRequest {
    List,
    Password { #[serde(rename = "currentPassword")] current_password: String, password: String },
    Revoke { device: String },
    Logout,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AccountInfo {
    user: Account,
    has_password: bool,
    can_set_password: bool,
    devices: Vec<PairedDevice>,
    #[serde(skip_deserializing)]
    fingerprint: String,
}

pub(super) fn forget_login(address: &str, id: &str) -> Result<(), String> {
    #[cfg(any(windows, target_os = "macos"))]
    match vault(address, id)?.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => (),
        Err(_) => return Err(VAULT.into()),
    }
    Ok(())
}

#[tauri::command]
pub async fn service_account(
    app: AppHandle, window: WebviewWindow, identity: String, request: AccountRequest,
) -> Result<Option<AccountInfo>, String> {
    locations::check_settings(&window)?;
    let loc = locations::current(&app)?;
    if identity != loc.identity() || !is_device(&loc.prefs.user) {
        return Err("连接已变化，请刷新后重试。".into());
    }
    let dav = loc.remote()?;
    if matches!(request, AccountRequest::Logout) {
        return locations::logout(&app, &loc).await.map(|_| None);
    }
    let mut result = dav.account(&request).await?;
    if locations::current(&app)?.identity() != identity {
        return Err("连接已变化，请刷新并核对操作结果。".into());
    }
    #[cfg(any(windows, target_os = "macos"))]
    if let Some(info) = &mut result {
        let raw = vault(&loc.prefs.address, &loc.prefs.user)?.get_password().map_err(|_| VAULT)?;
        info.fingerprint = super::discovery::fingerprint(raw.split_once(':').ok_or(VAULT)?.0)?;
    }
    Ok(result)
}

#[tauri::command]
pub async fn service_libraries(app:AppHandle, window:WebviewWindow, identity:String)->Result<Option<Catalog>,String>{
    locations::check_settings(&window)?;
    let loc=locations::current(&app)?;
    if loc.identity()!=identity || !is_device(&loc.prefs.user){
        return Err("请先连接知识服务。".into());
    }
    let dav=match loc.nas {
        Some(dav)=>dav,
        None=>restore(&loc.prefs.address,&loc.prefs.user)?,
    };
    let result=dav.libraries().await?;
    if locations::current(&app)?.identity()!=identity {return Err("知识库已切换，请刷新。".into());}
    Ok(result)
}

// 管理请求只接受固定的操作，服务地址和设备身份取自已配对连接。
// 不能让界面传入任意 URL、用户凭据或授予设备管理权的字段。
#[derive(Deserialize, Serialize)]
#[serde(tag = "action", rename_all = "kebab-case", deny_unknown_fields)]
pub enum AdminRequest {
    List,
    SetRegistration { mode: String },
    AddUser { user: String, name: String },
    AddLibrary { name: String },
    RenameLibrary { library: String, name: String },
    SetRole { library: String, user: String, role: String },
    Pair { user: String, label: String, mode: String },
    Revoke { device: String },
}

#[derive(Deserialize, Serialize)]
pub struct Directory {
    #[serde(rename = "registrationUntil", skip_serializing_if = "Option::is_none")]
    registration_until: Option<i64>,
    users: Vec<Account>,
    libraries: Vec<SharedLibrary>,
    devices: Vec<PairedDevice>,
    #[serde(skip_serializing_if = "Option::is_none")]
    ticket: Option<String>,
}

#[derive(Deserialize, Serialize)]
struct SharedLibrary {
    id: String,
    name: String,
    members: Vec<Member>,
}

#[derive(Deserialize, Serialize)]
struct Member {
    user: String,
    role: String,
}

#[derive(Deserialize, Serialize)]
struct PairedDevice {
    id: String,
    label: String,
    user: String,
    mode: String,
    admin: bool,
    current: bool,
}

#[tauri::command]
pub async fn service_admin(
    app: AppHandle,
    window: WebviewWindow,
    identity: String,
    request: AdminRequest,
) -> Result<Directory, String> {
    locations::check_settings(&window)?;
    let loc = locations::current(&app)?;
    if loc.identity() != identity || loc.prefs.mode == locations::Mode::Local {
        return Err("连接已变化，请重新打开存储与同步。".into());
    }
    let result = loc.remote()?.admin(&request).await?;
    if locations::current(&app)?.identity() != identity {
        return Err("连接已变化，请刷新并核对操作结果。".into());
    }
    Ok(result)
}

#[tauri::command]
pub async fn copy_pair_ticket(window: WebviewWindow, ticket: String) -> Result<(), String> {
    locations::check_settings(&window)?;
    let encoded = ticket.strip_prefix("mc1.").or_else(|| ticket.strip_prefix("mc2.")).ok_or(INVALID)?;
    if ticket.len() > 4096 || URL_SAFE_NO_PAD.decode(encoded).ok()
        .and_then(|bytes| serde_json::from_slice::<Ticket>(&bytes).ok()).is_none() {
        return Err(INVALID.into());
    }
    let error = "无法复制，请显示配对码后手动复制。";
    let mut clipboard = arboard::Clipboard::new().map_err(|_| error)?;
    let writer = clipboard.set();
    #[cfg(windows)]
    let writer = arboard::SetExtWindows::exclude_from_monitoring(writer);
    #[cfg(target_os = "macos")]
    let writer = arboard::SetExtApple::exclude_from_history(writer);
    writer.text(ticket).map_err(|_| error.into())
}

#[tauri::command]
pub async fn report_mailbox(
    app: AppHandle, window: WebviewWindow, identity: String, data: serde_json::Value,
) -> Result<serde_json::Value, String> {
    locations::check(&window)?;
    let loc=locations::current(&app)?;
    if loc.identity()!=identity || loc.prefs.shared() || !loc.remote()?.is_service() ||
        !matches!(data["action"].as_str(), Some("enable"|"disable"|"poll"|"finish"|"schedule")) {
        return Err("请先连接 NAS 个人知识库".into());
    }
    let mut data = data;
    if data["action"]=="schedule" { data["role"]="desktop".into(); }
    loc.remote()?.reports(data).await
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
    #[ignore = "临时回环服务验证发现、配对升级、登录和设备退出"]
    fn live_login() {
        use super::super::discovery::scan;
        let ticket = std::fs::read_to_string(std::env::var("MAGPIE_TEST_TICKET").unwrap()).unwrap();
        let address = std::env::var("MAGPIE_TEST_ADDRESS").unwrap();
        assert_eq!(endpoint(&address).unwrap().host_str(), Some("127.0.0.1"));
        let found = scan("127.0.0.1").unwrap().pop().unwrap();
        assert_eq!(found.address, address);
        let input = || Login {
            register: false,
            user: "owner".into(), label: "Second computer".into(),
            ca: found.ca.clone(), fingerprint: found.fingerprint.clone(),
        };
        let scratch = std::path::PathBuf::from(std::env::var_os("MAGPIE_DATA").unwrap());
        assert_eq!(scratch.parent().unwrap().canonicalize().unwrap(), std::env::temp_dir().canonicalize().unwrap());
        assert!(scratch.file_name().unwrap().to_string_lossy().starts_with("MagpieSyncTest-"));
        tauri::async_runtime::block_on(async {
            let (id, old, _) = pair(&ticket, &address).await.unwrap();
            forget_login(&address, &id).unwrap();
            old.put("existing.md", "before login", None).await.unwrap();
            let grant = std::process::Command::new("node")
                .arg(std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../server/admin.mjs"))
                .args(["grant-admin", &id]).output().unwrap();
            assert!(grant.status.success());
            let info = old.account(&AccountRequest::List).await.unwrap().unwrap();
            assert!(info.can_set_password && !info.has_password);
            let password = uuid::Uuid::new_v4().to_string();
            let set = AccountRequest::Password { current_password:String::new(), password:password.clone() };
            assert!(old.account(&set).await.unwrap().unwrap().has_password);
            let mut wrong = input();
            wrong.fingerprint.clear();
            assert!(login(wrong, &password, &address).await.is_err());
            assert!(login(input(), "wrong password", &address).await.is_err());
            let (other_id, _, _, _) = login(input(), &password, &address).await.unwrap();
            let restored = restore(&address, &other_id).unwrap();
            forget_login(&address, &other_id).unwrap();
            assert_eq!(restored.read("existing.md").await.unwrap().0, "before login");
            assert!(!restored.libraries().await.unwrap().unwrap().can_admin);
            assert_eq!(old.account(&AccountRequest::List).await.unwrap().unwrap().devices.len(), 2);
            restored.account(&AccountRequest::Logout).await.unwrap();
            assert!(restored.list().await.is_err());
            assert_eq!(old.read("existing.md").await.unwrap().0, "before login");
        });
    }

    #[test]
    #[ignore = "使用 MAGPIE_TEST_GATEWAY_SOCKET 指定专用网关的内网地址和端口"]
    fn live_gateway() {
        tauri::async_runtime::block_on(super::super::nas_wire::check_gateway());
    }

    #[test]
    #[ignore = "使用临时回环服务验证桌面端的私有库隔离、共享读写和撤权"]
    fn live_spaces() {
        let scratch = std::path::PathBuf::from(std::env::var_os("MAGPIE_DATA").unwrap());
        assert_eq!(scratch.parent().unwrap().canonicalize().unwrap(), std::env::temp_dir().canonicalize().unwrap());
        assert!(scratch.file_name().unwrap().to_string_lossy().starts_with("MagpieSyncTest-"));
        let address = std::env::var("MAGPIE_TEST_ADDRESS").unwrap();
        assert_eq!(endpoint(&address).unwrap().host_str(), Some("127.0.0.1"));
        let ticket = std::fs::read_to_string(scratch.join("ticket")).unwrap();
        let admin = |args: &[&str]| {
            let out = std::process::Command::new("node")
                .arg(std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../server/admin.mjs"))
                .args(args).output().unwrap();
            assert!(out.status.success());
            String::from_utf8(out.stdout).unwrap().trim().to_owned()
        };
        tauri::async_runtime::block_on(async {
            let (id, owner, account) = pair(&ticket, &address).await.unwrap();
            vault(&address, &id).unwrap().delete_credential().unwrap();
            assert_eq!(account, "owner");
            assert!(owner.admin(&AdminRequest::List).await.is_err());
            admin(&["grant-admin", &id]);
            assert!(owner.libraries().await.unwrap().unwrap().can_admin);
            let run = |request: serde_json::Value| {
                let request = serde_json::from_value(request).unwrap();
                let owner = &owner;
                async move { owner.admin(&request).await.unwrap() }
            };
            use serde_json::json;
            let ca = serde_json::from_slice::<Ticket>(&URL_SAFE_NO_PAD.decode(ticket.trim()[4..].as_bytes()).unwrap()).unwrap().ca;
            let fingerprint = super::super::discovery::fingerprint(&ca).unwrap();
            let input = |register| Login {
                register, user: "friend".into(), label: "Mac".into(), ca: ca.clone(), fingerprint: fingerprint.clone(),
            };
            let password = uuid::Uuid::new_v4().to_string();
            let status = || super::super::nas_wire::registration_status(&address, &ca, &fingerprint);
            assert!(!status().await.unwrap());
            let open = run(json!({"action":"set-registration","mode":"30m"})).await;
            assert!(open.registration_until.unwrap() > 0 && status().await.unwrap());
            let (first, mine, _, _) = login(input(true), &password, &address).await.unwrap();
            forget_login(&address, &first).unwrap();
            assert!(mine.admin(&AdminRequest::List).await.is_err());
            mine.put("signed-up.md", "personal", None).await.unwrap();
            run(json!({"action":"set-registration","mode":"closed"})).await;
            assert!(!status().await.unwrap());
            let (second, other, _, _) = login(input(false), &password, &address).await.unwrap();
            forget_login(&address, &second).unwrap();
            assert_eq!(other.read("signed-up.md").await.unwrap().0, "personal");
            let users = run(json!({"action":"add-user","user":"alice","name":"小明"})).await;
            assert!(users.users.iter().any(|u| u.id == "alice" && u.name == "小明"));
            let issued = run(json!({"action":"pair","user":"alice","label":"Mac","mode":"write"})).await;
            let (member_id, _, account) = pair(&issued.ticket.unwrap(), &address).await.unwrap();
            let member = restore(&address, &member_id).unwrap();
            vault(&address, &member_id).unwrap().delete_credential().unwrap();
            assert_eq!(account, "alice");
            assert!(member.admin(&AdminRequest::List).await.is_err());
            let name = "same.md";
            owner.put(name, "owner", None).await.unwrap();
            member.put(name, "alice", None).await.unwrap();
            let library = run(json!({"action":"add-library","name":"test"})).await;
            let shared = library.libraries[0].id.clone();
            let renamed = run(json!({"action":"rename-library","library":shared,"name":"协作"})).await;
            assert_eq!(renamed.libraries[0].name, "协作");
            let grant = |user:&str, role:&str| json!({"action":"set-role","library":shared,"user":user,"role":role});
            run(grant("owner","write")).await;
            let colleague = member.clone().in_library(&shared).unwrap();
            assert!(colleague.list().await.is_err());
            run(grant("alice","write")).await;
            assert_eq!(member.libraries().await.unwrap().unwrap().libraries[1].id, shared);
            let team = owner.clone().in_library(&shared).unwrap();
            assert!(team.admin(&AdminRequest::List).await.unwrap().devices.iter().any(|d| d.current && d.admin));
            colleague.put(name, "team", None).await.unwrap();
            assert_eq!(team.read(name).await.unwrap().0, "team");
            assert_eq!(owner.read(name).await.unwrap().0, "owner");
            assert_eq!(member.read(name).await.unwrap().0, "alice");
            run(grant("alice","read")).await;
            assert!(member.libraries().await.unwrap().unwrap().libraries[1].readonly);
            assert_eq!(colleague.read(name).await.unwrap().0, "team");
            assert!(colleague.put("blocked.md","private",None).await.is_err());
            run(grant("alice","none")).await;
            assert!(colleague.read(name).await.is_err());
            assert_eq!(colleague.libraries().await.unwrap().unwrap().libraries.len(), 1);
            assert_eq!(colleague.in_library("personal").unwrap().read(name).await.unwrap().0, "alice");
            run(json!({"action":"revoke","device":member_id})).await;
            assert!(member.list().await.is_err());
            admin(&["remove-admin", &id]);
            assert!(owner.admin(&AdminRequest::List).await.is_err());
        });
    }

    #[test]
    #[ignore = "使用回环地址的全新空测试库，模拟两台桌面离线编辑后同步研究数据"]
    fn live_research_sync() {
        let ticket = std::fs::read_to_string(std::env::var("MAGPIE_TEST_TICKET").unwrap()).unwrap();
        let address = std::env::var("MAGPIE_TEST_ADDRESS").unwrap();
        assert_eq!(endpoint(&address).unwrap().host_str(), Some("127.0.0.1"));
        tauri::async_runtime::block_on(async {
            let (id, dav, _) = pair(&ticket, &address).await.unwrap();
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
            let (id, dav, _) = pair(&ticket, &address).await.unwrap();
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
