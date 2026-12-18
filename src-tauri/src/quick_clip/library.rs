use super::locations::{check,current,Locations};
use tauri::{AppHandle,WebviewWindow,Manager,WebviewUrl,WebviewWindowBuilder,Emitter};
use std::{fs,io::Write,sync::atomic::{AtomicBool,Ordering}};
use serde::{Serialize,Deserialize};
use sha2::{Digest,Sha256};
use futures_util::{stream,StreamExt};

pub fn show(app:&AppHandle){
    static OPENING:AtomicBool=AtomicBool::new(false);
    if OPENING.swap(true,Ordering::AcqRel){return}
    let app=app.clone();
    std::thread::spawn(move||{
        if let Some(w)=app.get_webview_window("library"){
            let _=w.show();let _=w.unminimize();let _=w.set_focus();let _=w.emit("clips-changed",());
        }else if WebviewWindowBuilder::new(&app,"library",WebviewUrl::App("library.html".into()))
            .title("MagpieClip · 知识库").inner_size(1120.,760.).min_inner_size(780.,500.).center().build().is_err(){
            crate::toast::show_toast(&app,"无法打开知识库","err");
        }
        OPENING.store(false,Ordering::Release);
    });
}
pub(super) fn valid_name(s:&str)->bool{
    s.len()>3 && s.to_ascii_lowercase().ends_with(".md") && !s.contains(['/', '\\', ':']) && !s.chars().any(char::is_control)
}
fn version(raw:&str)->String{format!("{:x}",Sha256::digest(raw.as_bytes()))}
#[derive(Serialize)]
pub struct Row{name:String,raw:String,version:String,date:String}
#[derive(Serialize)]
pub struct Listing{dir:String,rows:Vec<Row>,skipped:usize,errors:Vec<String>}
#[derive(Deserialize)]
pub struct Change{name:String,version:String,tags:Vec<String>}

fn local_read(loc:&Locations,name:&str)->Result<(String,String),String>{
    if !loc.local.is_absolute(){return Err("请先选择本地目录".into())}
    let p=loc.local.join(name);
    let m=fs::symlink_metadata(&p).map_err(|e|e.to_string())?;
    if !m.is_file() || m.len()>4194304 || fs::symlink_metadata(&loc.local).map_err(|e|e.to_string())?.is_symlink(){return Err("不支持该文件".into())}
    let date:chrono::DateTime<chrono::Utc>=m.created().or_else(|_|m.modified()).map_err(|e|e.to_string())?.into();
    Ok((fs::read_to_string(p).map_err(|e|e.to_string())?,date.to_rfc3339()))
}
fn row(key:String,raw:String,date:String)->Row{
    Row{name:key,version:version(&raw),raw:raw.trim_start_matches('\u{feff}').to_string(),date}
}
#[tauri::command]
pub async fn load_library(app:AppHandle,window:WebviewWindow)->Result<Listing,String>{
    check(&window)?;
    let loc=current(&app)?;
    let mut out=Listing{dir:loc.label(),rows:vec![],skipped:0,errors:vec![]};
    for &nas in loc.order(){
        if nas {
            let dav=match loc.remote(){Ok(d)=>d,Err(e)=>{out.errors.push(e);continue}};
            let names=match dav.list().await{Ok(n)=>n,Err(e)=>{out.errors.push(e);continue}};
            let mut files=stream::iter(names).map(|name|async move{
                dav.read(&name).await.map(|(raw,_,date)|row(format!("nas:{name}"),raw,date))
            }).buffer_unordered(5);
            while let Some(result)=files.next().await{
                match result{Ok(r)=>out.rows.push(r),Err(_)=>out.skipped+=1}
            }
        }else{
            if !loc.local.is_absolute(){out.errors.push("请先选择本地目录".into());continue}
            let files=match fs::read_dir(&loc.local){
                Ok(f)=>f,
                Err(e) if e.kind()==std::io::ErrorKind::NotFound=>continue,
                Err(e)=>{out.errors.push(e.to_string());continue}
            };
            for entry in files.flatten(){
                let Some(name)=entry.file_name().to_str().map(str::to_owned) else {continue};
                if !valid_name(&name){continue}
                match local_read(&loc,&name){
                    Ok((raw,date))=>out.rows.push(row(format!("local:{name}"),raw,date)),
                    Err(_)=>out.skipped+=1
                }
            }
        }
    }
    Ok(out)
}
fn tagged(raw:&str,tags:&[String])->Result<String,String>{
    if tags.len()>256 || tags.iter().any(|t|t.trim().is_empty()||t.len()>1024||t.chars().any(char::is_control)){return Err("标签无效".into())}
    let mut seen=std::collections::HashSet::new();
    let tags:Vec<_>=tags.iter().filter(|t|seen.insert(t.to_lowercase())).collect();
    let line=format!("tags: {}",serde_json::to_string(&tags).map_err(|e|e.to_string())?);
    let body=raw.strip_prefix('\u{feff}').unwrap_or(raw);
    let bom=&raw[..raw.len()-body.len()];
    let nl=if body.starts_with("---\r\n") || body.lines().next().is_some_and(|l|body[l.len()..].starts_with("\r\n")){"\r\n"}else{"\n"};
    if !body.starts_with(&format!("---{nl}")){return Ok(format!("{bom}---{nl}{line}{nl}---{nl}{body}"))}
    let end=body.find(&format!("{nl}---{nl}")).ok_or("属性区不完整，已保留原文")?;
    let head=&body[..end];
    let Some(start)=head.find(&format!("{nl}tags:")).map(|p|p+nl.len()) else{return Ok(format!("{bom}{head}{nl}{line}{}",&body[end..]))};
    let stop=start+head[start..].find(nl).unwrap_or(head.len()-start);
    if head[stop..].strip_prefix(nl).is_some_and(|rest|rest.starts_with([' ','\t','-'])||rest.lines().any(|s|s.starts_with("tags:"))){return Err("暂不修改多行或重复标签".into())}
    Ok(format!("{bom}{}{line}{}",&body[..start],&body[stop..]))
}
fn replace_local(loc:&Locations,name:&str,expected:&str,next:&str)->Result<(),String>{
    let path=loc.local.join(name);
    let mut tmp=tempfile::NamedTempFile::new_in(&loc.local).map_err(|e|e.to_string())?;
    tmp.as_file().set_permissions(fs::metadata(&path).map_err(|e|e.to_string())?.permissions()).map_err(|e|e.to_string())?;
    tmp.write_all(next.as_bytes()).and_then(|_|tmp.as_file().sync_all()).map_err(|e|e.to_string())?;
    if local_read(loc,name)?.0!=expected{return Err("文件已变化，请刷新".into())}
    tmp.persist(&path).map_err(|e|e.to_string())?;
    Ok(())
}
#[tauri::command]
pub async fn update_tags(app:AppHandle,window:WebviewWindow,dir:String,changes:Vec<Change>)->Result<(),String>{
    check(&window)?;
    let loc=current(&app)?;
    if dir!=loc.label(){return Err("目录已变化，请刷新".into())}
    let mut batch=vec![];
    for c in &changes{
        let (place,name)=c.name.split_once(':').ok_or("文件名无效")?;
        let nas=place=="nas";
        if !matches!(place,"local"|"nas") || !loc.order().contains(&nas) || !valid_name(name){return Err("摘录位置无效".into())}
        let (raw,etag)=if nas{let (raw,etag,_)=loc.remote()?.read(name).await?;(raw,etag)}else{local_read(&loc,name)?};
        if nas && (!etag.starts_with('"') || !etag.ends_with('"')) {return Err("NAS 未提供强 ETag，无法安全修改标签".into())}
        if version(&raw)!=c.version{return Err("文件已变化，请刷新后重试".into())}
        let next=tagged(&raw,&c.tags)?;
        if next.len()>4194304{return Err("修改后摘录超过 4 MB，已保留原文件".into())}
        batch.push((nas,name,raw,etag,next));
    }
    let mut done:Vec<(&str,String,String)>=vec![];
    let mut remote_done=false;
    for (nas,name,raw,etag,next) in batch{
        let result=if nas {loc.remote()?.put(name,&next,Some(&etag)).await}else{replace_local(&loc,name,&raw,&next)};
        if let Err(e)=result{
            let mut partial=remote_done||nas;
            for (file,before,after) in done.iter().rev(){
                if replace_local(&loc,file,after,before).is_err(){partial=true}
            }
            return Err(if partial {format!("{e}，部分文件已更新，请刷新")}else{e})
        }
        if nas{remote_done=true}else{done.push((name,raw,next));}
    }
    Ok(())
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn keep_markdown(){
        let raw="\u{feff}---\r\ntags: []\r\n---\r\n正文\r\ntags: unchanged";
        assert_eq!(tagged(raw,&["AI".into(),"ai".into()]).unwrap(),raw.replacen("[]",r#"["AI"]"#,1));
        assert!(tagged("---\ntags:\n - a\n---\ntext",&[]).is_err());
        assert!(!valid_name("../a.md"));
    }
}
