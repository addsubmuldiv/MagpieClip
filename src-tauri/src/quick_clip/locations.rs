use super::{dav::Dav,library::status};
use sha2::{Digest,Sha256};
use serde::{Deserialize,Serialize};
use std::{fs,path::PathBuf,sync::Mutex,io::Write};
use tauri::{AppHandle,Emitter,Manager,WebviewWindow};

#[derive(Default,Clone,Copy,Serialize,Deserialize,PartialEq)]
#[serde(rename_all="camelCase")]
pub enum Mode { #[default] Local, Nas, LocalFirst, NasFirst }
#[derive(Default,Clone,Serialize,Deserialize)]
pub struct Preferences {
    pub mode:Mode,
    pub address:String,
    pub user:String,
    pub local:Option<PathBuf>,
    #[serde(default)]
    pub sync_minutes:u32,
    #[serde(default)]
    pub scheduled_only:bool,
    #[serde(default)]
    pub sync_research:bool,
    #[serde(default)]
    pub offline_cache:bool,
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
            super::service::restore(&prefs.address,&prefs.user).ok()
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
        self.order().iter().map(|nas|if *nas{format!("NAS · {}",self.prefs.address)}else{if self.local.is_absolute(){format!("本地 · {}",self.local.display())}else{"本地目录不可用".into()}}).collect::<Vec<_>>().join(" → ")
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
    Ok(serde_json::json!({"prefs":loc.prefs,"local":loc.local,"connected":loc.nas.is_some(),
        "identity":loc.identity(),"cacheBytes":bytes,"cachedAt":time,"estimatedBytes":estimate}))
}
#[tauri::command]
pub async fn choose_folder(window:WebviewWindow)->Result<Option<PathBuf>,String>{
    check_settings(&window)?;
    Ok(rfd::AsyncFileDialog::new().set_title("选择摘录文件夹").pick_folder().await.map(|f|f.path().to_owned()))
}
#[tauri::command]
pub async fn configure_storage(app:AppHandle,window:WebviewWindow,mut prefs:Preferences,password:String)->Result<(),String>{
    check_settings(&window)?;
    let prev=current(&app)?;
    if prefs.mode!=Mode::Nas { if let Some(path)=&prefs.local{
        if !path.is_absolute() || !path.is_dir(){return Err("请选择现有的本地目录".into())}
    }
    }
    let nas=if prefs.mode==Mode::Local {
        prefs.address=prev.prefs.address.clone(); prefs.user=prev.prefs.user.clone(); None
    }else{
        prefs.address=super::dav::endpoint(&prefs.address)?.to_string();
        let dav=if prefs.user=="@pair" {
            let (id,dav)=super::service::pair(&password,&prefs.address).await?;
            prefs.user=id;
            dav
        }else if password.is_empty() && prefs.address==prev.prefs.address && prefs.user==prev.prefs.user {
            match prev.nas.clone(){
                Some(dav)=>dav,
                None if super::service::is_device(&prefs.user)=>super::service::restore(&prefs.address,&prefs.user)?,
                None=>return Err("请填写 NAS 账号和密码".into())
            }
        } else {Dav::new(&prefs.address,&prefs.user,password)?};
        dav.list().await?;
        Some(dav)
    };
    prefs.offline_cache &= prefs.mode == Mode::Nas;
    let loc=Locations{local:local_dir(&app,&prefs).unwrap_or_default(),prefs,nas};
    let _sync=super::library::sync::SYNC.try_lock().ok_or("同步进行中，请稍后更改存储位置")?;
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
