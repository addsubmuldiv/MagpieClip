use reqwest::{Client, Method, RequestBuilder, Response, Url};
use std::time::Duration;
use quick_xml::{Reader, events::Event};
use percent_encoding::percent_decode_str;

#[derive(Clone)]
pub(super) struct Dav {
    client: Client,
    base: Url,
    user: String,
    password: String,
}

pub(super) fn endpoint(value: &str) -> Result<Url,String> {
    let mut url=Url::parse(value.trim()).map_err(|_|"请输入完整的 HTTPS 文件夹地址")?;
    if url.scheme()!="https" || url.host_str().is_none() || url.password().is_some() ||
        !url.username().is_empty() || url.query().is_some() || url.fragment().is_some() || url.path()=="/" {
        return Err("请填写 NAS 上的 HTTPS 文件夹地址，账号与密码分开填写".into());
    }
    if !url.path().ends_with('/') {url.path_segments_mut().unwrap().push("");}
    Ok(url)
}

async fn checked(r: RequestBuilder) -> Result<Response,String> {
    let res=r.send().await.map_err(|_|"无法连接 NAS，请检查网络、地址和 HTTPS 证书")?;
    match res.status().as_u16() {
        200|201|204|207=>Ok(res),
        401|403=>Err("NAS 拒绝访问，请检查账号、密码和文件夹权限".into()),
        404|409=>Err("找不到 NAS 文件夹或文件".into()),
        412=>Err("NAS 文件已变化，请刷新后重试".into()),
        n=>Err(format!("NAS 请求失败（HTTP {n}）")),
    }
}
async fn text(mut res:Response)->Result<String,String>{
    let mut data=Vec::new();
    while let Some(chunk)=res.chunk().await.map_err(|_|"NAS 读取中断")? {
        if data.len()+chunk.len()>4*1024*1024{return Err("NAS 响应超过 4 MB".into())}
        data.extend_from_slice(&chunk);
    }
    String::from_utf8(data).map_err(|_|"无法读取 UTF-8 内容".into())
}
impl Dav {
    pub fn new(address:&str,user:&str,password:String)->Result<Self,String>{
        if user.is_empty() || user.contains(':') || password.is_empty(){return Err("请填写 NAS 账号和密码".into())}
        let client=Client::builder().redirect(reqwest::redirect::Policy::none()).timeout(Duration::from_secs(15))
            .connect_timeout(Duration::from_secs(5)).build().map_err(|_|"无法创建 NAS 连接")?;
        Ok(Self{client,base:endpoint(address)?,user:user.into(),password})
    }
    fn request(&self,method:Method,name:Option<&str>)->Result<RequestBuilder,String>{
        let mut url=self.base.clone();
        if let Some(name)=name{
            if !super::library::valid_name(name){return Err("无效的摘录文件名".into())}
            url.path_segments_mut().unwrap().pop_if_empty().push(name);
        }
        Ok(self.client.request(method,url).basic_auth(&self.user,Some(&self.password)))
    }
    pub async fn list(&self)->Result<Vec<String>,String>{
        let r=self.request(Method::from_bytes(b"PROPFIND").unwrap(),None)?
            .header("Depth","1").header("Content-Type","application/xml; charset=utf-8")
            .body(r#"<d:propfind xmlns:d="DAV:"><d:prop><d:resourcetype/></d:prop></d:propfind>"#);
        let res=checked(r).await?;
        if res.status().as_u16()!=207{return Err("请确认这是 WebDAV 地址，不能使用网页登录地址".into())}
        names(&self.base,&text(res).await?)
    }
    pub async fn read(&self,name:&str)->Result<(String,String,String),String>{
        let res=checked(self.request(Method::GET,Some(name))?).await?;
        if res.status().as_u16()!=200{return Err("NAS 文件读取失败".into())}
        let etag=res.headers().get("etag").and_then(|v|v.to_str().ok()).unwrap_or_default().to_owned();
        let date=res.headers().get("last-modified").and_then(|v|v.to_str().ok()).unwrap_or_default().to_owned();
        Ok((text(res).await?,etag,date))
    }
    pub async fn put(&self,name:&str,body:&str,etag:Option<&str>)->Result<(),String>{
        let r=self.request(Method::PUT,Some(name))?.header("Content-Type","text/markdown; charset=utf-8").body(body.to_owned());
        let r=match etag{
            None=>r.header("If-None-Match","*"),
            Some(s) if s.starts_with('"')&&s.ends_with('"')=>r.header("If-Match",s),
            _=>return Err("NAS 未提供强 ETag，为避免覆盖，不能修改标签".into())
        };
        let res=checked(r).await?;
        if res.status().as_u16()==207{return Err("NAS 未确认写入".into())}
        Ok(())
    }
}

// 只取配置目录的直接子文件，绝不向响应中的任意地址转发认证信息。
fn names(base:&Url,xml:&str)->Result<Vec<String>,String>{
    let mut reader=Reader::from_str(xml);
    let mut files=std::collections::BTreeSet::new();
    let mut found=false;
    loop {
        match reader.read_event().map_err(|_|"WebDAV 列表格式错误")? {
            Event::Start(e) if e.local_name().as_ref()==b"multistatus"=>found=true,
            Event::Start(e) if e.local_name().as_ref()==b"href"=>{
                let raw=reader.read_text(e.name()).map_err(|_|"WebDAV 路径无效")?;
                let raw=raw.decode().map_err(|_|"路径编码错误")?;
                let href=quick_xml::escape::unescape(&raw).map_err(|_|"WebDAV 路径编码错误")?;
                let Ok(url)=base.join(&href) else {continue};
                if url.origin()!=base.origin(){continue}
                let Some(rest)=url.path().strip_prefix(base.path()) else {continue};
                let Ok(name)=percent_decode_str(rest).decode_utf8() else {continue};
                if super::library::valid_name(&name){files.insert(name.into_owned());}
            }
            Event::Eof=>break,
            _=>{}
        }
    }
    if !found{return Err("未收到 WebDAV 文件列表".into())}
    Ok(files.into_iter().collect())
}
#[cfg(test)]
mod tests{
    use super::*;
    #[test]
    fn scoped_listing(){
        assert!(endpoint("http://nas/a").is_err());
        assert!(endpoint("https://user:secret@nas/a").is_err());
        let url=endpoint("https://nas:5006/Notes").unwrap();
        let xml=r#"<d:multistatus xmlns:d="DAV:"><d:href>/Notes/a%20b.md</d:href><d:href>/Notes/%2E%2E%2Fx.md</d:href><d:href>https://elsewhere/Notes/x.md</d:href><d:href>/Notes/sub/x.md</d:href></d:multistatus>"#;
        assert_eq!(names(&url,xml).unwrap(),["a b.md"]);
    }
}
#[cfg(test)]
mod integration {
    use super::*;
    use crate::quick_clip::locations::{Locations,Mode,Preferences};
    use std::io::{BufRead,BufReader,Read,Write};
    use std::net::TcpListener;

    #[test]
    fn remote_read_write_conflict_and_priority(){
        let socket=TcpListener::bind("127.0.0.1:0").unwrap();
        let base=Url::parse(&format!("http://{}/notes/",socket.local_addr().unwrap())).unwrap();
        let peer=std::thread::spawn(move||{
            for (method,status,content) in [
                ("PROPFIND","207 Multi-Status",r#"<multistatus xmlns="DAV:"><response><href>/notes/a.md</href></response></multistatus>"#),
                ("GET","200 OK","old"),("PUT","412 Precondition Failed",""),("PUT","201 Created",""),
                ("PUT","503 Service Unavailable",""),("PUT","201 Created",""),("PUT","403 Forbidden","")
            ]{
                let (mut conn,_)=socket.accept().unwrap();
                conn.set_read_timeout(Some(Duration::from_secs(4))).unwrap();
                let mut r=BufReader::new(&conn);
                let mut line=String::new();
                r.read_line(&mut line).unwrap();
                assert!(line.starts_with(&format!("{method} /notes/")));
                let mut headers=String::new();
                while !headers.ends_with("\r\n\r\n"){assert!(r.read_line(&mut headers).unwrap()>0);}
                let headers=headers.to_lowercase();
                assert!(headers.contains("authorization: basic "));
                if method=="PROPFIND"{assert!(headers.contains("depth: 1"))}
                let size=headers.lines().find_map(|l|l.strip_prefix("content-length: ")).unwrap_or("0").parse().unwrap();
                let mut data=vec![0;size];
                r.read_exact(&mut data).unwrap();
                if method=="PUT"{
                    if status.starts_with("412"){assert!(headers.contains("if-match: \"v1\""))}
                    else{assert!(headers.contains("if-none-match: *"));assert_eq!(data,b"note")}
                }
                write!(conn,"HTTP/1.1 {status}\r\nETag: \"v1\"\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{content}",content.len()).unwrap();
            }
        });
        tauri::async_runtime::block_on(async {
            let dav=Dav{base,client:Client::builder().no_proxy().timeout(Duration::from_secs(4)).build().unwrap(),user:"test".into(),password:"test".into()};
            assert_eq!(dav.list().await.unwrap(),["a.md"]);
            let (old,etag,_)=dav.read("a.md").await.unwrap();
            assert_eq!(old,"old");
            assert!(dav.put("a.md","new",Some(&etag)).await.is_err());
            let tmp=tempfile::tempdir().unwrap();
            let mut loc=Locations{prefs:Preferences{mode:Mode::NasFirst,..Default::default()},local:tmp.path().to_owned(),nas:Some(dav)};
            assert_eq!(loc.save("note").await.unwrap(),"已保存到NAS");
            assert_eq!(std::fs::read_dir(&loc.local).unwrap().count(),0);
            assert!(loc.save("note").await.unwrap().contains("已改存到本地"));
            loc.prefs.mode=Mode::LocalFirst;
            assert_eq!(loc.save("note").await.unwrap(),"已保存到本地");
            assert_eq!(std::fs::read_dir(&loc.local).unwrap().count(),2);
            loc.local=std::fs::read_dir(&loc.local).unwrap().next().unwrap().unwrap().path();
            assert!(loc.save("note").await.unwrap().contains("已改存到NAS"));
            assert!(loc.save("note").await.is_err());
            loc.prefs.mode=Mode::Nas;
            loc.nas=None;
            assert!(loc.save("note").await.is_err());
        });
        peer.join().unwrap();
    }
}
