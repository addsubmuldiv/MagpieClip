use super::dav::Dav;
use serde::{Deserialize,Serialize};
use std::{fs,path::PathBuf,sync::Mutex,io::Write};
use tauri::{AppHandle,Manager,WebviewWindow};

#[derive(Default,Clone,Copy,Serialize,Deserialize,PartialEq)]
#[serde(rename_all="camelCase")]
pub enum Mode { #[default] Local, Nas, LocalFirst, NasFirst }
#[derive(Default,Clone,Serialize,Deserialize)]
pub struct Preferences {
    pub mode:Mode,
    pub address:String,
    pub user:String,
    pub local:Option<PathBuf>,
}
#[derive(Clone)]
pub struct Locations {
    pub prefs:Preferences,
    pub local:PathBuf,
    pub(super) nas:Option<Dav>,
}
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
        *state=Some(Locations{local:local_dir(app,&prefs).unwrap_or_default(),prefs,nas:None});
    }
    let mut value=state.as_ref().unwrap().clone();
    value.local=local_dir(app,&value.prefs).unwrap_or_default();
    Ok(value)
}
impl Locations {
    pub fn order(&self)->&'static [bool]{
        match self.prefs.mode{Mode::Local=>&[false],Mode::Nas=>&[true],Mode::LocalFirst=>&[false,true],Mode::NasFirst=>&[true,false]}
    }
    pub fn label(&self)->String{
        self.order().iter().map(|nas|if *nas{format!("NAS · {}",self.prefs.address)}else{if self.local.is_absolute(){format!("本地 · {}",self.local.display())}else{"本地目录不可用".into()}}).collect::<Vec<_>>().join(" → ")
    }
    pub(super) fn remote(&self)->Result<&Dav,String>{self.nas.as_ref().ok_or_else(||"请在存储设置中连接 NAS".into())}
    pub async fn save(&self,content:&str)->Result<String,String>{
        if content.len()>4194304 {return Err("单条摘录不能超过 4 MB，请分段保存".into())}
        let id=format!("{}-{}",chrono::Local::now().format("%Y%m%d-%H%M%S-%3f"),uuid::Uuid::new_v4().simple());
        let mut failures=vec![];
        for &nas in self.order(){
            let (place,result)=if nas {
                ("NAS",match self.remote(){
                    Ok(dav)=>dav.put(&format!("{id}-00.md"),content,None).await,
                    Err(e)=>Err(e)
                })
            }else{
                ("本地",if !self.local.is_absolute() || (self.prefs.local.is_some() && !self.local.is_dir()){Err("所选目录不可用".into())}else{super::storage::write_note(&self.local,&id,content).map_err(|e|e.to_string())})
            };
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
#[tauri::command]
pub fn storage_info(app:AppHandle,window:WebviewWindow)->Result<serde_json::Value,String>{
    check(&window)?;
    let loc=current(&app)?;
    Ok(serde_json::json!({"prefs":loc.prefs,"local":loc.local,"connected":loc.nas.is_some()}))
}
#[tauri::command]
pub async fn choose_folder(window:WebviewWindow)->Result<Option<PathBuf>,String>{
    check(&window)?;
    Ok(rfd::AsyncFileDialog::new().set_title("选择摘录文件夹").pick_folder().await.map(|f|f.path().to_owned()))
}
#[tauri::command]
pub async fn configure_storage(app:AppHandle,window:WebviewWindow,mut prefs:Preferences,password:String)->Result<(),String>{
    check(&window)?;
    let prev=current(&app)?;
    if prefs.mode!=Mode::Nas { if let Some(path)=&prefs.local{
        if !path.is_absolute() || !path.is_dir(){return Err("请选择现有的本地目录".into())}
    }
    }
    let nas=if prefs.mode==Mode::Local {
        prefs.address=prev.prefs.address.clone(); prefs.user=prev.prefs.user.clone(); None
    }else{
        prefs.address=super::dav::endpoint(&prefs.address)?.to_string();
        let dav=if password.is_empty() && prefs.address==prev.prefs.address && prefs.user==prev.prefs.user {
            prev.remote()?.clone()
        } else {Dav::new(&prefs.address,&prefs.user,password)?};
        dav.list().await?;
        Some(dav)
    };
    let loc=Locations{local:local_dir(&app,&prefs).unwrap_or_default(),prefs,nas};
    let path=config(&app)?;
    let dir=path.parent().unwrap();
    fs::create_dir_all(dir).map_err(|e|e.to_string())?;
    let mut tmp=tempfile::NamedTempFile::new_in(dir).map_err(|e|e.to_string())?;
    tmp.write_all(&serde_json::to_vec(&loc.prefs).map_err(|e|e.to_string())?).map_err(|e|e.to_string())?;
    tmp.persist(path).map_err(|e|e.to_string())?;
    *ACTIVE.lock().unwrap()=Some(loc);
    Ok(())
}
