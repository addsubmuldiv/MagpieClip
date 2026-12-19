use super::{dav::Dav,library::status};
use sha2::{Digest,Sha256};
use serde::{Deserialize,Serialize};
use std::{fs,path::PathBuf,sync::Mutex,io::Write};
use tauri::{AppHandle,Emitter,Manager,WebviewWindow};

#[derive(Default,Clone,Copy,Serialize,Deserialize,PartialEq)]
#[serde(rename_all="camelCase")]
pub enum Mode { #[default] Local, Nas, LocalFirst, NasFirst }
fn personal()->String{"personal".into()}
#[derive(Default,Clone,Serialize,Deserialize)]
pub struct Preferences {
    pub mode:Mode,
    pub address:String,
    pub user:String,
    pub local:Option<PathBuf>,
    #[serde(default)]
    pub account:String,
    #[serde(default)]
    pub login_server:String,
    #[serde(default="personal")]
    pub library:String,
    #[serde(default)]
    pub library_name:String,
    #[serde(default)]
    pub personal_local:Option<PathBuf>,
    #[serde(default)]
    pub sync_minutes:u32,
    #[serde(default)]
    pub scheduled_only:bool,
    #[serde(default)]
    pub sync_research:bool,
    #[serde(default)]
    pub offline_cache:bool,
}
impl Preferences {
    pub(super) fn shared(&self)->bool {
        !self.library.is_empty() && self.library!="personal"
    }
    fn managed_personal(&self)->bool {
        !self.login_server.is_empty() || (!self.account.is_empty() && self.account!="owner")
    }
    fn managed(&self)->bool {
        self.shared() || self.managed_personal()
    }
    fn private_path(&self)->Option<PathBuf>{
        if self.shared(){self.personal_local.clone()}else{self.local.clone()}
    }
    // 旧版个人库保留原来的同步基线和草稿标识。
    pub(super) fn sync_key(&self)->String{
        let mut key=if self.login_server.is_empty(){
            format!("{}\n{}",self.address,self.user)
        }else{
            // 同账号再次登录会签发新的设备凭据。仍要找到原有本地目录和离线修改。
            format!("login\n{}\n{}\n{}",self.address,self.login_server,self.account)
        };
        if self.shared(){key.push('\n');key.push_str(&self.library);}
        key
    }
}
#[derive(Clone)]
pub struct Locations {
    pub prefs:Preferences,
    pub local:PathBuf,
    pub(super) nas:Option<Dav>,
}
// 与快照提交共用一把短时锁，避免清理后被旧的读取请求写回。
pub(super) static SETTINGS_WRITE:Mutex<()>=Mutex::new(());
static ACTIVE:Mutex<Option<Locations>>=Mutex::new(None);
fn config(app:&AppHandle)->Result<PathBuf,String>{
    Ok(app.path().app_config_dir().map_err(|e|e.to_string())?.join("clips.json"))
}
fn local_dir(app:&AppHandle,prefs:&Preferences)->Result<PathBuf,String>{
    if let Some(dir)=prefs.local.clone(){return Ok(dir)}
    let vault=crate::settings::current(app).obsidian.vault_path;
    if !vault.trim().is_empty(){
        let root=PathBuf::from(vault);
        if !root.is_absolute(){return Err("请重新选择 Obsidian 目录".into())}
        return Ok(root.join("Clips"))
    }
    #[cfg(windows)]
    if let Ok(root)=app.path().local_data_dir(){
        if let Ok(path)=fs::read_to_string(root.join("MagpieClip/folder.txt")){
            let path=PathBuf::from(path.trim());
            if path.is_absolute(){return Ok(path)}
        }
    }
    let docs=app.path().document_dir().map_err(|e|e.to_string())?;
    let old=docs.join("Magpie/Clips");
    Ok(if old.is_dir(){old}else{docs.join("MagpieClip/Clips")})
}
pub fn current(app:&AppHandle)->Result<Locations,String>{
    let path=config(app)?;
    let mut state=ACTIVE.lock().unwrap();
    if state.is_none(){
        let prefs:Preferences=match fs::read(path){
            Ok(data)=>serde_json::from_slice(&data).map_err(|_|"无法读取摘录设置")?,
            Err(e) if e.kind()==std::io::ErrorKind::NotFound=>Preferences::default(),
            Err(e)=>return Err(e.to_string())
        };
        let nas=if prefs.mode!=Mode::Local && super::service::is_device(&prefs.user) {
            super::service::restore(&prefs.address,&prefs.user).and_then(|d|d.in_library(&prefs.library)).ok()
        }else{None};
        *state=Some(Locations{local:local_dir(app,&prefs).unwrap_or_default(),prefs,nas});
    }
    let mut value=state.as_ref().unwrap().clone();
    value.local=local_dir(app,&value.prefs).unwrap_or_default();
    Ok(value)
}
impl Locations {
    // 同一对目录调整保存顺序不换库。仅 NAS 的库不随本机默认路径变化。
    pub fn identity(&self)->String {
        let mut key = Sha256::new();
        if self.prefs.mode != Mode::Nas {
            key.update(b"local\0");
            key.update(self.local.as_os_str().as_encoded_bytes());
        }
        if self.prefs.mode != Mode::Local {
            key.update(b"\0nas\0");
            key.update(self.prefs.address.as_bytes());
            key.update(b"\0");
            key.update(self.prefs.user.as_bytes());
            if self.prefs.shared(){
                key.update(b"\0library\0");
                key.update(self.prefs.library.as_bytes());
            }
        }
        format!("{:x}",key.finalize())
    }
    pub fn connected(&self)->bool { self.nas.is_some() }
    pub fn auto_sync(&self)->bool {
        self.prefs.sync_minutes>0 && self.order().len()==2 && self.connected()
    }
    pub async fn sync_revision(&self)->Result<Option<String>,String>{
        self.remote()?.sync_revision().await
    }
    pub fn order(&self)->&'static [bool]{
        match self.prefs.mode{Mode::Local=>&[false],Mode::Nas=>&[true],Mode::LocalFirst=>&[false,true],Mode::NasFirst=>&[true,false]}
    }
    pub fn label(&self)->String{
        let location=self.order().iter().map(|nas|if *nas{format!("NAS · {}",self.prefs.address)}else{if self.local.is_absolute(){format!("本地 · {}",self.local.display())}else{"本地目录不可用".into()}}).collect::<Vec<_>>().join(" → ");
        if self.prefs.shared(){format!("共享库「{}」 · {location}",self.prefs.library_name)}
        else if self.prefs.managed(){format!("个人库 · {location}")}
        else{location}
    }
    pub(super) fn remote(&self)->Result<&Dav,String>{self.nas.as_ref().ok_or_else(||"请打开「设置」中的「存储与同步」连接 NAS".into())}
    #[cfg(test)]
    pub async fn save(&self,content:&str)->Result<String,String>{self.save_clip(content,(false,false)).await}
    pub async fn save_clip(&self,content:&str,allow:(bool,bool))->Result<String,String>{
        let id=format!("{}-{}",chrono::Local::now().format("%Y%m%d-%H%M%S-%3f"),uuid::Uuid::new_v4().simple());
        let mut failures=vec![];
        for &nas in self.order(){
            let place=if nas {"NAS"} else {"本地"};
            let result=async {
                let content=super::library::attachments::externalize(self,nas,"clip.md",content).await?;
                if content.len()>4194304 {return Err("单条摘录不能超过 4 MB，请分段保存".into())}
                if nas {
                    let dav=self.remote()?;
                    let file=super::service::filename(dav,&content).unwrap_or_else(||format!("{id}-00.md"));
                    dav.put_clip(&file,&content,allow).await
                }else{
                    if !self.local.is_absolute() || (self.prefs.local.is_some() && !self.local.is_dir()){
                        return Err("所选目录不可用".into())
                    }
                    super::storage::write_note(&self.local,&id,&content).map_err(|e|e.to_string())
                }
            }.await;
            match result{
                Ok(())=>return Ok(if failures.is_empty(){format!("已保存到{place}")}else{format!("{}，已改存到{place}",failures.join("；"))}),
                Err(e)=>failures.push(format!("{place}未确认写入（{e}）"))
            }
        }
        Err(failures.join("；"))
    }
}
pub fn check(w:&WebviewWindow)->Result<(),String>{
    if w.label()=="library"{Ok(())}else{Err("请从知识库操作".into())}
}
// 设置窗只管理保存位置。读写笔记和同步冲突仍限制在知识库窗口。
pub(super) fn check_settings(window:&WebviewWindow)->Result<(),String>{
    if window.label()=="main"{Ok(())}else{Err("请从设置窗口操作".into())}
}
#[tauri::command]
pub fn storage_info(app:AppHandle,window:WebviewWindow)->Result<serde_json::Value,String>{
    check_settings(&window)?;
    let loc=current(&app)?;
    let (bytes,time,estimate)=status::Store::new(&app,&loc)?.info();
    Ok(serde_json::json!({"prefs":loc.prefs,"local":loc.local,"connected":loc.nas.is_some(),"managed":loc.prefs.managed_personal(),
        "identity":loc.identity(),"cacheBytes":bytes,"cachedAt":time,"estimatedBytes":estimate}))
}
#[tauri::command]
pub async fn choose_folder(window:WebviewWindow)->Result<Option<PathBuf>,String>{
    check_settings(&window)?;
    Ok(rfd::AsyncFileDialog::new().set_title("选择摘录文件夹").pick_folder().await.map(|f|f.path().to_owned()))
}
// 每个成员的个人库和每个共享库各自拥有本地根目录。切换库时忽略界面携带的旧路径。
// 设备撤权后保留已下载的文件，新配对的设备不能自动沿用旧设备的目录。
fn select_folder(root:&std::path::Path,prefs:&mut Preferences,prev:&Preferences)->Result<(),String>{
    let same=prefs.address==prev.address && prefs.user==prev.user;
    prefs.personal_local=if prefs.shared() && same {prev.private_path()}else{None};
    if prefs.managed(){
        if !super::service::is_device(&prefs.user) || !super::service::valid_library(&prefs.library){
            return Err("请重新配对后选择知识库。".into());
        }
        let name=format!("{:x}",Sha256::digest(prefs.sync_key()));
        fs::create_dir_all(root).map_err(|_|"无法创建独立的本地目录。")?;
        super::local::mkdir(root,&name)?;
        prefs.local=Some(root.join(name));
    }else{
        if same && prev.shared(){prefs.local=prev.private_path();}
        if let Some(path)=&prefs.local{
            if !path.is_absolute() || (!path.is_dir() && prefs.mode!=Mode::Nas){
                return Err("请选择现有的本地目录".into());
            }
            if root.exists() && path.exists(){
                let folder=fs::canonicalize(path).map_err(|_|"无法确认本地目录")?;
                let reserved=fs::canonicalize(root).map_err(|_|"无法确认独立目录")?;
                if folder.starts_with(&reserved) || reserved.starts_with(&folder){
                    return Err("请为个人资料选择独立的文件夹，避免与其他库混用。".into());
                }
            }
        }
    }
    Ok(())
}

#[tauri::command]
pub async fn configure_storage(app:AppHandle,window:WebviewWindow,mut prefs:Preferences,password:String,login:Option<super::service::Login>)->Result<(),String>{
    check_settings(&window)?;
    // 先保留切换时机，避免成功签发新设备或消耗邀请码后才发现正在同步。
    let _sync=super::library::sync::SYNC.try_lock().ok_or("同步进行中，请稍后更改存储位置")?;
    let prev=current(&app)?;
    if prefs.library.is_empty(){ prefs.library=personal(); }
    prefs.account.clear();
    prefs.login_server.clear();
    prefs.library_name.clear();
    let nas=if prefs.mode==Mode::Local {
        prefs.library=personal();
        prefs.account=prev.prefs.account.clone();
        prefs.login_server=prev.prefs.login_server.clone();
        prefs.address=prev.prefs.address.clone(); prefs.user=prev.prefs.user.clone(); None
    }else{
        prefs.address=super::dav::endpoint(&prefs.address)?.to_string();
        let dav=if prefs.user=="@login" {
            let (id,dav,account,server)=super::service::login(login.ok_or("请选择 NAS。")?,&password,&prefs.address).await?;
            prefs.library=personal();
            prefs.account=account;
            prefs.login_server=server;
            prefs.user=id;
            dav
        }else if prefs.user=="@pair" {
            let (id,dav,account)=super::service::pair(&password,&prefs.address).await?;
            prefs.library=personal();
            prefs.account=account;
            prefs.user=id;
            dav
        }else if password.is_empty() && prefs.address==prev.prefs.address && prefs.user==prev.prefs.user {
            prefs.account=prev.prefs.account.clone();
            prefs.login_server=prev.prefs.login_server.clone();
            let dav=match prev.nas.clone(){
                Some(dav)=>dav,
                None if super::service::is_device(&prefs.user)=>super::service::restore(&prefs.address,&prefs.user)?,
                None=>return Err("请填写 NAS 账号和密码".into())
            };
            if dav.is_service(){
                if prefs.shared(){
                    let catalog=dav.libraries().await?.ok_or("请先更新 NAS 服务。")?;
                    let expected=if prefs.account.is_empty(){"owner"}else{&prefs.account};
                    if catalog.user.id!=expected{return Err("配对账号已变化，请重新配对。".into());}
                    let lib=catalog.libraries.into_iter().find(|item|item.id==prefs.library)
                        .ok_or("此账号无法访问所选知识库，请刷新列表。")?;
                    prefs.library_name=lib.name;
                }
                dav.in_library(&prefs.library)?
            }else{
                prefs.library=personal();
                dav
            }
        } else {
            if super::service::is_device(&prefs.user){return Err("更换设备请使用配对码。".into());}
            prefs.library=personal();
            Dav::new(&prefs.address,&prefs.user,password)?
        };
        if prefs.user==prev.prefs.user || !super::service::is_device(&prefs.user){
            dav.list().await?;
        }
        Some(dav)
    };
    let spaces=app.path().app_local_data_dir().map_err(|_|"无法定位应用目录")?.join(".magpieclip-spaces");
    select_folder(&spaces,&mut prefs,&prev.prefs)?;
    prefs.offline_cache &= prefs.mode == Mode::Nas;
    let loc=Locations{local:local_dir(&app,&prefs).unwrap_or_default(),prefs,nas};
    let _lock = SETTINGS_WRITE.lock().unwrap();
    let current_loc = current(&app)?;
    if current_loc.identity() != prev.identity() || current_loc.prefs.offline_cache != prev.prefs.offline_cache {
        return Err("存储设置已变化，请重新打开设置".into());
    }
    if prev.prefs.offline_cache && (!loc.prefs.offline_cache || prev.identity() != loc.identity()) {
        status::Store::new(&app,&prev)?.clear()?;
    }
    persist(&app,loc)
}

// 先在 NAS 注销本机令牌，再切换至独立的纯本地目录。保留原库中未同步的文件。
pub(super) async fn logout(app:&AppHandle,prev:&Locations)->Result<(),String>{
    let _sync=super::library::sync::SYNC.try_lock().ok_or("同步进行中，请稍后退出。")?;
    if prev.identity()!=current(app)?.identity(){return Err("连接已变化，请先刷新。".into())}
    let local=app.path().app_local_data_dir().map_err(|_|"无法定位应用目录")?.join("OfflineClips");
    fs::create_dir_all(&local).map_err(|_|"无法创建本地目录。")?;
    prev.remote()?.account(&super::service::AccountRequest::Logout).await?;
    let _lock=SETTINGS_WRITE.lock().unwrap();
    if prev.identity()!=current(app)?.identity(){return Err("连接已变化，请先刷新。".into())}
    let prefs=Preferences{local:Some(local.clone()),library:personal(),..Default::default()};
    persist(app,Locations{local,prefs,nas:None})?;
    super::service::forget_login(&prev.prefs.address,&prev.prefs.user)
}

// 断网也能停止本机缓存和删除已有副本，不要求重新登录。
pub(super) fn clear_cache(app:&AppHandle,identity:&str)->Result<(),String>{
    let _lock=SETTINGS_WRITE.lock().unwrap();
    let mut loc=current(app)?;
    if loc.identity()!=identity {return Err("存储位置已变化，请重新打开设置".into())}
    status::Store::new(app,&loc)?.clear()?;
    loc.prefs.offline_cache=false;
    persist(app,loc)
}

fn persist(app:&AppHandle,loc:Locations)->Result<(),String>{
    let path=config(app)?;
    let dir=path.parent().unwrap();
    fs::create_dir_all(dir).map_err(|e|e.to_string())?;
    let mut tmp=tempfile::NamedTempFile::new_in(dir).map_err(|e|e.to_string())?;
    tmp.write_all(&serde_json::to_vec(&loc.prefs).map_err(|e|e.to_string())?).map_err(|e|e.to_string())?;
    tmp.persist(path).map_err(|e|e.to_string())?;
    *ACTIVE.lock().unwrap()=Some(loc);
    let _=app.emit_to("library","storage-changed",());
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn login_restores_same_account_but_not_other_accounts() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().join("spaces");
        let mut login = Preferences {
            user:format!("mc1_{}", "x".repeat(32)), account:"owner".into(),
            login_server:"CA1".into(), library:personal(), ..Default::default()
        };
        select_folder(&root,&mut login,&Preferences::default()).unwrap();
        let mut other = Preferences {user:format!("mc1_{}", "y".repeat(32)), ..login.clone()};
        select_folder(&root,&mut other,&login).unwrap();
        assert_eq!(login.local, other.local);
        other.account = "alice".into();
        select_folder(&root,&mut other,&login).unwrap();
        assert_ne!(login.local, other.local);
        other.account = "owner".into();
        other.login_server = "CA2".into();
        select_folder(&root,&mut other,&login).unwrap();
        assert_ne!(login.local, other.local);
    }

    #[test]
    fn switching_spaces_restores_original_directory_and_sync_key() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().join("spaces");
        let original = tmp.path().join("notes");
        fs::create_dir(&original).unwrap();
        let owner: Preferences = serde_json::from_value(serde_json::json!({
            "mode":"localFirst","local":original,"address":"https://nas/library/",
            "user":format!("mc1_{}", "a".repeat(32))
        })).unwrap();
        assert_eq!(owner.sync_key(), format!("{}\n{}",owner.address,owner.user));
        let mut a = Preferences {library:"s_a".into(), ..owner.clone()};
        select_folder(&root,&mut a,&owner).unwrap();
        assert!(a.local.as_ref().unwrap().starts_with(&root));
        let mut b = Preferences {library:"s_b".into(), personal_local:a.local.clone(), ..a.clone()};
        select_folder(&root,&mut b,&a).unwrap();
        assert_ne!(a.local,b.local);
        let identity = |prefs:Preferences| Locations {
            prefs:Preferences {mode:Mode::Nas,..prefs}, local:PathBuf::new(), nas:None
        }.identity();
        assert_ne!(identity(a.clone()),identity(b.clone()));
        let mut back = Preferences {library:personal(), ..b.clone()};
        select_folder(&root,&mut back,&b).unwrap();
        assert_eq!(back.local,owner.local);
        assert_eq!(identity(back.clone()),identity(owner.clone()));
        let mut other = Preferences {account:"alice".into(),user:format!("mc1_{}", "b".repeat(32)),..back};
        select_folder(&root,&mut other,&owner).unwrap();
        assert_ne!(other.local,owner.local);
        let mut shared = Preferences {library:"s_a".into(),..other.clone()};
        select_folder(&root,&mut shared,&other).unwrap();
        assert_ne!(shared.local,other.local);
        assert_ne!(shared.local,a.local);
        let mut unsafe_path = Preferences {local:shared.local.clone(), ..owner.clone()};
        assert!(select_folder(&root,&mut unsafe_path,&owner).is_err());
    }
}
