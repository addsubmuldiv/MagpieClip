use super::library::{valid_name, valid_path};
use super::local::{valid_attachment, MAX_ATTACHMENT};
use percent_encoding::percent_decode_str;
use quick_xml::{events::Event, Reader};
use reqwest::{Client, Method, RequestBuilder, Response, Url};
use std::{collections::BTreeMap, time::Duration};

#[derive(Clone)]
pub(super) struct Dav {
    library: Option<String>,
    storage_only: std::sync::Arc<std::sync::atomic::AtomicBool>,
    client: Client,
    base: Url,
    user: String,
    password: String,
}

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

pub(super) const ACCESS_DENIED: &str = "NAS 拒绝访问，请检查账号、密码和文件夹权限";

async fn checked(r: RequestBuilder) -> Result<Response, String> {
    let res = r
        .send()
        .await
        .map_err(|_| "无法连接 NAS，请检查网络、地址和 HTTPS 证书")?;
    match res.status().as_u16() {
        200 | 201 | 204 | 207 => Ok(res),
        401 | 403 => Err(ACCESS_DENIED.into()),
        404 | 409 => Err("找不到 NAS 文件夹或文件".into()),
        405 => Err("NAS 不允许此操作，或同名文件夹已存在".into()),
        412 => Err("NAS 文件已变化或目标已存在，请刷新后重试".into()),
        n => Err(format!("NAS 请求失败（HTTP {n}）")),
    }
}

async fn response_bytes(mut res: Response, limit: usize) -> Result<Vec<u8>, String> {
    let mut data = Vec::new();
    while let Some(chunk) = res.chunk().await.map_err(|_| "NAS 读取中断")? {
        if data.len() + chunk.len() > limit {
            return Err("NAS 响应超过大小限制".into());
        }
        data.extend_from_slice(&chunk);
    }
    Ok(data)
}

async fn text(res: Response) -> Result<String, String> {
    String::from_utf8(response_bytes(res, 4 * 1024 * 1024).await?)
        .map_err(|_| "无法读取 UTF-8 内容".into())
}

pub(super) fn strong_etag(value: &str) -> Result<&str, String> {
    if value.len() < 2
        || !value.starts_with('"')
        || !value.ends_with('"')
        || value[1..value.len() - 1]
            .bytes()
            .any(|b| !(b == 0x21 || (0x23..=0x7e).contains(&b)))
    {
        return Err("NAS 未提供强 ETag，为避免覆盖，不能修改文件".into());
    }
    Ok(value)
}

impl Dav {
    pub(super) fn paired(client: Client, address: &str, id:&str, token:&str)->Result<Self,String>{
        Ok(Self{client,base:endpoint(address)?,user:id.into(),password:token.into(),storage_only:Default::default(),library:None})
    }

    pub(super) fn in_library(mut self, id: &str) -> Result<Self, String> {
        if !self.is_service() || !super::service::valid_library(id) {
            return Err("知识库无效，请重新选择。".into());
        }
        self.library = (id != "personal").then(|| id.to_owned());
        self.storage_only = Default::default();
        Ok(self)
    }

    // 即便原共享库已撤权，仍可用原设备身份列出有权访问的库。
    pub(super) async fn libraries(&self) -> Result<Option<super::service::Catalog>, String> {
        if !self.is_service() { return Err("请先配对。".into()); }
        let res = self.client.get(self.base.join("/v1/libraries").unwrap())
            .basic_auth(&self.user,Some(&self.password)).send().await
            .map_err(|_|"无法连接 NAS，请稍后重试。")?;
        match res.status().as_u16() {
            400 | 404 | 405 => return Ok(None),
            200 => {}
            _ => return Err("无法获取知识库，请检查设备访问权限。".into()),
        }
        let catalog: super::service::Catalog = serde_json::from_slice(&response_bytes(res,524288).await?)
            .map_err(|_|"无法读取知识库列表。")?;
        catalog.validate()?;
        Ok(Some(catalog))
    }

    pub(super) async fn account(
        &self,
        request: &super::service::AccountRequest,
    ) -> Result<Option<super::service::AccountInfo>, String> {
        use super::service::AccountRequest;
        if !self.is_service() {
            return Err("请先连接 MagpieClip 知识服务。".into());
        }
        let url = self.base.join("/v1/account").unwrap();
        let req = match request {
            AccountRequest::List => self.client.get(url),
            AccountRequest::Logout => self.client.post(self.base.join("/v1/logout").unwrap())
                .json(&serde_json::json!({})),
            _ => self.client.post(url).json(request),
        };
        let response = req.basic_auth(&self.user, Some(&self.password)).send().await
            .map_err(|_| "连接 NAS 失败，请检查网络后刷新。")?;
        let status = response.status().as_u16();
        let bytes = response_bytes(response, 1024 * 1024).await?;
        match status {
            200 => serde_json::from_slice(&bytes).map(Some)
                .map_err(|_| "无法读取账号信息，请检查 NAS 服务版本。".into()),
            204 | 401 if matches!(request, AccountRequest::Logout) => Ok(None),
            400 | 404 | 405 if matches!(request, AccountRequest::List) => Ok(None),
            401 if matches!(request, AccountRequest::Password { .. }) =>
                Err("原密码不正确或设备授权已失效。".into()),
            401 | 403 => Err("当前设备无权操作，请检查设备授权。".into()),
            409 if matches!(request, AccountRequest::Logout) =>
                Err("无法退出，请确认已在 NAS 取消本机的管理权限后重试。".into()),
            409 => Err("账号信息有变化，请刷新后重试。".into()),
            429 => Err("尝试次数过多，请稍后再试。".into()),
            _ => Err("操作未完成，请检查填写的内容并刷新。".into()),
        }
    }

    // 管理的是整台服务的授权表。这里和列出可用库一样，始终按设备认证，
    // 不附加当前共享库的编号，避免切换库或撤权影响管理入口。
    pub(super) async fn admin(
        &self,
        request: &super::service::AdminRequest,
    ) -> Result<super::service::Directory, String> {
        if !self.is_service() {
            return Err("请先配对 MagpieClip 知识服务。".into());
        }
        let url = self.base.join("/v1/admin").unwrap();
        let req = match request {
            super::service::AdminRequest::List => self.client.get(url),
            _ => self.client.post(url).json(request),
        };
        let res = req.basic_auth(&self.user, Some(&self.password))
            .send().await.map_err(|_| "无法确认操作结果，请检查 NAS 连接后刷新。")?;
        let status = res.status().as_u16();
        let bytes = response_bytes(res, 1024 * 1024).await?;
        match status {
            200 | 201 => serde_json::from_slice(&bytes)
                .map_err(|_| "无法读取用户与共享库，请检查 NAS 服务版本。".into()),
            401 | 403 => Err("当前设备没有管理权限，请刷新列表。".into()),
            404 | 405 => Err("请先更新 NAS 上的 MagpieClip 服务。".into()),
            400 | 409 => {
                #[derive(serde::Deserialize)]
                struct Problem { error: String }
                let msg = serde_json::from_slice::<Problem>(&bytes).ok()
                    .map(|v| v.error)
                    .filter(|s| !s.is_empty() && s.len() <= 400 && !s.chars().any(char::is_control));
                Err(msg.unwrap_or_else(|| "操作未完成，请检查填写的内容并刷新列表。".into()))
            }
            _ => Err("操作未完成，请刷新列表后重试。".into()),
        }
    }

    pub(super) fn is_service(&self)->bool {
        super::service::is_device(&self.user) && self.base.path()=="/library/"
    }
    pub(super) fn manages_research(&self)->bool {
        self.is_service() && !self.storage_only.load(std::sync::atomic::Ordering::Acquire)
    }

    // 只把设备凭据发给配对服务。旧服务缺少此入口，仍可正常使用 WebDAV 同步。
    pub(super) async fn sync_revision(&self) -> Result<Option<String>, String> {
        if !self.is_service() { return Ok(None); }
        let res = self.request(Method::GET, self.base.join("/v1/sync-revision").unwrap())
            .timeout(Duration::from_secs(3)).send().await.map_err(|_| "暂时无法连接 NAS")?;
        match res.status().as_u16() {
            // 旧版服务把未知的非 /library/ 路径当作无效文件路径，返回 400。
            400 | 404 | 405 => return Ok(None),
            200 => {}
            _ => return Err("暂时无法检查 NAS 变化".into()),
        }
        #[derive(serde::Deserialize)]
        struct Signal { revision: String }
        let signal: Signal = serde_json::from_slice(&response_bytes(res, 512).await?)
            .map_err(|_| "无法读取 NAS 变化")?;
        if signal.revision.len() != 32 || !signal.revision.bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-')) {
            return Err("NAS 变化标记无效".into());
        }
        Ok(Some(signal.revision))
    }

    pub(super) async fn analyze(&self,path:&str,version:&str,cross:bool)->Result<bool,String>{
        let req=self.request(Method::POST,self.base.join("/v1/analyze").unwrap())
            .json(&serde_json::json!({"path":path,"version":version,"cross":cross}));
        Ok(checked(req).await?.status().as_u16()==201)
    }
    pub(super) async fn tasks(&self, action:&str,id:Option<String>)->Result<serde_json::Value,String>{
        let url=self.base.join("/v1/tasks").unwrap();
        let req=if action=="list"{self.request(Method::GET,url)}
            else{self.request(Method::POST,url).json(&serde_json::json!({"action":action,"id":id}))};
        serde_json::from_str(&text(checked(req).await?).await?).map_err(|_|"无法读取后台任务".into())
    }

    pub(super) async fn put_clip(&self,name:&str,body:&str,allow:(bool,bool))->Result<(),String>{
        if !self.is_service(){return self.put(name,body,None).await}
        let Some(id)=super::service::clip_id(body) else{return self.put(name,body,None).await};
        let req=self.request(Method::PUT,self.url(name,false)?)
            .header("If-None-Match","*").header("X-Magpie-Operation",&id)
            .header("X-Magpie-Research",if allow.0 {"yes"}else{"no"})
            .header("X-Magpie-Cross",if allow.1 {"yes"}else{"no"})
            .header("Content-Type","text/markdown; charset=utf-8").body(body.to_owned());
        if let Err(error)=checked(req).await {
            // 响应丢失时先核实提交记录及内容，再决定是否按用户设置回退。
            let url=self.base.join(&format!("/v1/operations/{id}")).unwrap();
            if checked(self.request(Method::GET,url)).await.is_err()
                || !self.read(name).await.is_ok_and(|(raw,_,_)|raw==body) {return Err(error)}
        }
        Ok(())
    }
    pub fn new(address: &str, user: &str, password: String) -> Result<Self, String> {
        if user.is_empty() || user.contains(':') || password.is_empty() {
            return Err("请填写 NAS 账号和密码".into());
        }
        let client = Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(Duration::from_secs(15))
            .connect_timeout(Duration::from_secs(5))
            .build()
            .map_err(|_| "无法创建 NAS 连接")?;
        Ok(Self {
            library: None,
            storage_only: Default::default(),
            client,
            base: endpoint(address)?,
            user: user.into(),
            password,
        })
    }

    // 每个路径段独立编码。不能把文件名作为 URL 拼接或解释为绝对地址。
    fn url(&self, path: &str, dir: bool) -> Result<Url, String> {
        if dir && path.is_empty() {
            return Ok(self.base.clone());
        }
        if !valid_path(path) || (!dir && !valid_name(path.rsplit('/').next().unwrap_or(""))) {
            return Err("无效的 NAS 相对路径".into());
        }
        let mut url = self.base.clone();
        {
            let mut segments = url.path_segments_mut().unwrap();
            segments.pop_if_empty().extend(path.split('/'));
            if dir {
                segments.push("");
            }
        }
        Ok(url)
    }
    fn attachment_url(&self, path: &str) -> Result<Url, String> {
        if !valid_attachment(path) {
            return Err("附件路径无效".into());
        }
        let mut url = self.base.clone();
        url.path_segments_mut()
            .unwrap()
            .pop_if_empty()
            .extend(path.split('/'));
        Ok(url)
    }

    pub async fn attachment_exists(&self, path: &str) -> Result<bool, String> {
        let url = self.attachment_url(path)?;
        for method in [Method::HEAD, Method::GET] {
            let is_head = method == Method::HEAD;
            let res = self
                .request(method, url.clone())
                .send()
                .await
                .map_err(|_| "无法确认 NAS 上的附件状态")?;
            match res.status().as_u16() {
                200 => return Ok(true),
                404 => return Ok(false),
                405 | 501 if is_head => continue,
                401 | 403 => return Err(ACCESS_DENIED.into()),
                _ => return Err("无法确认 NAS 上的附件状态".into()),
            }
        }
        Err("无法确认 NAS 上的附件状态".into())
    }

    pub async fn read_bytes(&self, path: &str) -> Result<Vec<u8>, String> {
        let res = checked(self.request(Method::GET, self.attachment_url(path)?)).await?;
        if res.status().as_u16() != 200 {
            return Err("NAS 附件读取失败".into());
        }
        response_bytes(res, MAX_ATTACHMENT).await
    }

    pub async fn create_bytes(&self, path: &str, bytes: &[u8]) -> Result<(), String> {
        if bytes.len() > MAX_ATTACHMENT {
            return Err("附件超过 3 MiB".into());
        }
        let mime = if path.ends_with(".png") {
            "image/png"
        } else {
            "image/jpeg"
        };
        let req = self
            .request(Method::PUT, self.attachment_url(path)?)
            .header("If-None-Match", "*")
            .header("Content-Type", mime)
            .body(bytes.to_vec());
        if checked(req).await?.status().as_u16() == 207 {
            return Err("NAS 未确认附件写入".into());
        }
        Ok(())
    }

    fn request(&self, method: Method, url: Url) -> RequestBuilder {
        let req = self.client.request(method, url);
        // 旧服务会忽略新请求头，额外限定设备名，防止降级后将共享内容写入个人库。
        if let Some(id) = &self.library {
            req.header("X-Magpie-Library",id)
                .basic_auth(format!("{}~{id}",self.user),Some(&self.password))
        } else {
            req.basic_auth(&self.user, Some(&self.password))
        }
    }
    async fn properties(&self, url: &Url, depth: &str) -> Result<Vec<Resource>, String> {
        let r = self
            .request(Method::from_bytes(b"PROPFIND").unwrap(), url.clone())
            .header("Depth", depth)
            .header("Content-Type", "application/xml; charset=utf-8")
            .body(r#"<d:propfind xmlns:d="DAV:"><d:prop><d:resourcetype/></d:prop></d:propfind>"#);
        let res = checked(r).await?;
        if res.status().as_u16() != 207 {
            return Err("请确认这是 WebDAV 地址，不能使用网页登录地址".into());
        }
        if self.is_service() && url == &self.base {
            self.storage_only.store(
                res.headers().get("x-magpie-storage-only").is_some_and(|v| v == "1"),
                std::sync::atomic::Ordering::Release,
            );
        }
        resources(&text(res).await?)
    }

    pub async fn entries(&self, dir: &str) -> Result<Vec<(String, bool)>, String> {
        let base = self.url(dir, true)?;
        children(&base, self.properties(&base, "1").await?)
    }
    pub async fn list(&self) -> Result<Vec<String>, String> {
        Ok(self
            .entries("")
            .await?
            .into_iter()
            .filter_map(|(name, dir)| (!dir).then_some(name))
            .collect())
    }
    // 目录清单中未出现某项不代表已删除。用户选择按缺失侧处理时再确认一次。
    pub async fn missing(&self, name: &str) -> Result<bool, String> {
        let res = self.request(Method::GET, self.url(name, false)?)
            .send().await.map_err(|_| "无法确认 NAS 上的文件状态")?;
        Ok(res.status().as_u16() == 404)
    }
    pub async fn read(&self, name: &str) -> Result<(String, String, String), String> {
        let res = checked(self.request(Method::GET, self.url(name, false)?)).await?;
        if res.status().as_u16() != 200 {
            return Err("NAS 文件读取失败".into());
        }
        let etag = res
            .headers()
            .get("etag")
            .and_then(|v| v.to_str().ok())
            .unwrap_or_default()
            .to_owned();
        let date = res
            .headers()
            .get("last-modified")
            .and_then(|v| v.to_str().ok())
            .unwrap_or_default()
            .to_owned();
        Ok((text(res).await?, etag, date))
    }
    pub async fn put(&self, name: &str, body: &str, etag: Option<&str>) -> Result<(), String> {
        let r = self
            .request(Method::PUT, self.url(name, false)?)
            .header("Content-Type", "text/markdown; charset=utf-8")
            .body(body.to_owned());
        let r = match etag {
            None => r.header("If-None-Match", "*"),
            Some(s) => r.header("If-Match", strong_etag(s)?),
        };
        let res = checked(r).await?;
        if res.status().as_u16() == 207 {
            return Err("NAS 未确认写入".into());
        }
        Ok(())
    }
    pub async fn mkdir(&self, dir: &str) -> Result<(), String> {
        if dir.is_empty() {
            return Err("不能创建根目录".into());
        }
        let req = self
            .request(Method::from_bytes(b"MKCOL").unwrap(), self.url(dir, true)?)
            .header("If-None-Match", "*");
        if checked(req).await?.status().as_u16() != 201 {
            return Err("NAS 未确认创建文件夹".into());
        }
        Ok(())
    }

    // WebDAV DELETE 对目录会递归生效，不能只靠 .md 后缀推断文件类型。
    async fn verify_type(&self, url: &Url, dir: bool) -> Result<(), String> {
        let mut props = self.properties(url, "0").await?;
        if props.len() == 1 {
            let item = props.pop().unwrap();
            if item.dir == Some(dir)
                && resolve(url, &item.href).is_some_and(|other| {
                    same_path(url, &other) && (dir || !other.path().ends_with('/'))
                })
            {
                return Ok(());
            }
        }
        Err("无法确认 NAS 源文件或目录类型，操作已取消".into())
    }
    pub async fn delete(&self, path: &str, etag: &str) -> Result<(), String> {
        let url = self.url(path, false)?;
        let tag = strong_etag(etag)?;
        self.verify_type(&url, false).await?;
        let res = checked(self.request(Method::DELETE, url).header("If-Match", tag)).await?;
        if !matches!(res.status().as_u16(), 200 | 204) {
            return Err("NAS 未确认删除".into());
        }
        Ok(())
    }
    pub async fn rename_dir(&self, from: &str, to: &str) -> Result<(), String> {
        if from.is_empty() || to.is_empty() || from == to || to.starts_with(&format!("{from}/")) {
            return Err("不能移动根目录或移入自身".into());
        }
        let source = self.url(from, true)?;
        let target = self.url(to, true)?;
        self.verify_type(&source, true).await?;
        let req = self
            .request(Method::from_bytes(b"MOVE").unwrap(), source)
            .header("Destination", target.as_str())
            .header("Overwrite", "F");
        if checked(req).await?.status().as_u16() != 201 {
            return Err("NAS 未确认无覆盖移动".into());
        }
        Ok(())
    }
}

#[derive(Default)]
struct Resource {
    href: String,
    dir: Option<bool>,
}

fn resolve(base: &Url, href: &str) -> Option<Url> {
    let url = base.join(href).ok()?;
    (url.origin() == base.origin()
        && url.username().is_empty()
        && url.password().is_none()
        && url.query().is_none()
        && url.fragment().is_none())
    .then_some(url)
}

fn same_path(a: &Url, b: &Url) -> bool {
    let decode = |s: &str| percent_decode_str(s.trim_end_matches('/')).collect::<Vec<u8>>();
    decode(a.path()) == decode(b.path())
}

fn children(base: &Url, items: Vec<Resource>) -> Result<Vec<(String, bool)>, String> {
    let mut result = BTreeMap::new();
    for item in items {
        let Some(url) = resolve(base, &item.href) else {
            continue;
        };
        if same_path(base, &url) {
            if item.dir == Some(false) {
                return Err("该 NAS 地址不是文件夹".into());
            }
            continue;
        }
        let path = url.path().trim_end_matches('/');
        let Some((parent, tail)) = path.rsplit_once('/') else {
            continue;
        };
        if percent_decode_str(parent).ne(percent_decode_str(base.path().trim_end_matches('/'))) {
            continue;
        }
        let Ok(name) = percent_decode_str(tail).decode_utf8() else {
            continue;
        };
        let dir = item.dir.unwrap_or_else(|| url.path().ends_with('/'));
        if !name.contains('/') && valid_path(&name) && (dir || valid_name(&name)) {
            result.insert(name.into_owned(), dir);
        }
    }
    Ok(result.into_iter().collect())
}

// 只认 response 直属的 href，不能把锁持有人的 href 等嵌套属性当作文件。
fn resources(xml: &str) -> Result<Vec<Resource>, String> {
    let mut reader = Reader::from_str(xml);
    reader.config_mut().expand_empty_elements = true;
    let mut items = Vec::new();
    let mut item = Resource::default();
    let mut path = Vec::<Vec<u8>>::new();
    let mut prop_type = None;
    let mut found = false;
    loop {
        match reader.read_event().map_err(|_| "WebDAV 列表格式错误")? {
            Event::Start(e) => {
                let local = e.local_name();
                let tag = local.as_ref();
                let parent = path.last().map(Vec::as_slice).unwrap_or_default();
                match (parent, tag) {
                    (b"", b"multistatus") => found = true,
                    (b"multistatus", b"response") => item = Resource::default(),
                    (b"response", b"href")
                    | (b"multistatus", b"href")
                    | (b"response", b"status")
                    | (b"propstat", b"status") => {
                        let raw = reader.read_text(e.name()).map_err(|_| "WebDAV 路径无效")?;
                        let raw = raw.decode().map_err(|_| "路径编码错误")?;
                        let value =
                            quick_xml::escape::unescape(&raw).map_err(|_| "WebDAV 路径编码错误")?;
                        if tag == b"status" {
                            // PROPFIND 外层的 207 可能包含拒绝访问的目录。忽略内部错误
                            // 会把一个缺失子树的列表当成完整快照保存。
                            if value.split_whitespace().nth(1) != Some("200") {
                                return Err("NAS 未能完整列出文件，请检查目录权限后重试".into());
                            }
                        } else if parent == b"multistatus" {
                            items.push(Resource {
                                href: value.into_owned(),
                                dir: None,
                            });
                        } else {
                            item.href = value.into_owned();
                        }
                        continue;
                    }
                    (b"response", b"propstat") => {
                        prop_type = None;
                    }
                    (b"prop", b"resourcetype") => prop_type = Some(false),
                    (b"resourcetype", b"collection") => prop_type = Some(true),
                    _ => {}
                }
                path.push(tag.to_owned());
            }
            Event::End(e) => {
                match e.local_name().as_ref() {
                    b"propstat" if prop_type.is_some() => item.dir = prop_type,
                    b"response" if !item.href.is_empty() => items.push(std::mem::take(&mut item)),
                    _ => {}
                }
                path.pop();
            }
            Event::Eof => break,
            _ => {}
        }
    }
    if !found || !path.is_empty() {
        return Err("未收到完整的 WebDAV 文件列表".into());
    }
    Ok(items)
}

#[cfg(test)]
fn names(base: &Url, xml: &str) -> Result<Vec<String>, String> {
    Ok(children(base, resources(xml)?)?
        .into_iter()
        .filter_map(|(name, dir)| (!dir).then_some(name))
        .collect())
}
#[cfg(test)]
impl Dav {
    pub(super) fn mock(base: Url) -> Self {
        assert_eq!(base.host_str(), Some("127.0.0.1"));
        Self {
            library: None,
            storage_only: Default::default(),
            base,
            client: Client::builder()
                .no_proxy()
                .redirect(reqwest::redirect::Policy::none())
                .timeout(Duration::from_secs(4))
                .build()
                .unwrap(),
            user: "test".into(),
            password: "test".into(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn scoped_listing() {
        assert!(endpoint("http://nas/a").is_err());
        assert!(endpoint("https://user:secret@nas/a").is_err());
        let url = endpoint("https://nas:5006/Notes").unwrap();
        let xml = r#"<d:multistatus xmlns:d="DAV:"><d:href>/Notes/a%20b.md</d:href><d:href>/Notes/%2E%2E%2Fx.md</d:href><d:href>https://elsewhere/Notes/x.md</d:href><d:href>/Notes/sub/x.md</d:href></d:multistatus>"#;
        assert_eq!(names(&url, xml).unwrap(), ["a b.md"]);
        for failed in [
            "<status>HTTP/1.1 403 Forbidden</status>",
            "<propstat><status>HTTP/1.1 500 Error</status></propstat>",
        ] {
            let partial=format!("<multistatus><response><href>/Notes/x/</href>{failed}</response></multistatus>");
            assert!(names(&url,&partial).is_err());
        }
    }
}
#[cfg(test)]
mod folder_tests {
    use super::*;
    use std::io::{BufRead, BufReader, Read, Write};

    #[test]
    fn binary_attachment_requests_are_scoped_and_conditional() {
        let server = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let base = Url::parse(&format!("http://{}/notes/", server.local_addr().unwrap())).unwrap();
        let dav = Dav::mock(base);
        let path = format!("attachments/{}.jpg", "a".repeat(64));
        assert!(dav.attachment_url("attachments/../secret.jpg").is_err());
        assert!(dav.url(&path, false).is_err());
        let image = b"\xff\xd8\xff\x00";
        let expected = path.clone();
        let peer = std::thread::spawn(move || {
            for (method, code) in [
                ("HEAD", 404),
                ("PUT", 201),
                ("HEAD", 405),
                ("GET", 200),
                ("GET", 200),
                ("PUT", 412),
            ] {
                let (mut conn, _) = server.accept().unwrap();
                conn.set_read_timeout(Some(Duration::from_secs(4))).unwrap();
                let mut reader = BufReader::new(&conn);
                let mut headers = String::new();
                while !headers.ends_with("\r\n\r\n") {
                    assert!(reader.read_line(&mut headers).unwrap() > 0);
                }
                assert!(headers.starts_with(&format!("{method} /notes/{expected} HTTP/")));
                if method == "PUT" {
                    let headers = headers.to_lowercase();
                    assert!(headers.contains("if-none-match: *"));
                    assert!(headers.contains("content-type: image/jpeg"));
                    let mut data = [0; 4];
                    reader.read_exact(&mut data).unwrap();
                    assert_eq!(&data, image);
                }
                let body: &[u8] = if method == "GET" { image } else { &[] };
                write!(
                    conn,
                    "HTTP/1.1 {code} Test\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                    body.len()
                )
                .unwrap();
                conn.write_all(body).unwrap();
            }
        });
        tauri::async_runtime::block_on(async {
            assert!(!dav.attachment_exists(&path).await.unwrap());
            dav.create_bytes(&path, image).await.unwrap();
            assert!(dav.attachment_exists(&path).await.unwrap());
            assert_eq!(dav.read_bytes(&path).await.unwrap(), image);
            assert!(dav.create_bytes(&path, image).await.is_err());
        });
        peer.join().unwrap();
    }

    #[test]
    fn nested_listing_and_conditional_changes() {
        let server = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let base = Url::parse(&format!("http://{}/notes/", server.local_addr().unwrap())).unwrap();
        let dav = Dav::mock(base.clone());
        assert!(dav.url("../test.md", false).is_err());
        assert!(dav.url("/a.md", false).is_err());
        assert!(dav.url("a//b.md", false).is_err());
        assert_eq!(
            dav.url("a b/c#/文.md", false).unwrap().path(),
            "/notes/a%20b/c%23/%E6%96%87.md"
        );
        let peer = std::thread::spawn(move || {
            let listing = r#"<multistatus xmlns="DAV:"><response><href>/notes/a%20b/</href><propstat><prop><resourcetype><collection/></resourcetype></prop></propstat></response><response><href>file.md</href><propstat><prop><resourcetype/></prop></propstat></response><response><href>sub</href><propstat><prop><resourcetype><collection/></resourcetype></prop></propstat></response><response><href>sub/other.md</href></response><response><href>ignore.txt</href></response></multistatus>"#;
            let file = r#"<multistatus xmlns="DAV:"><response><href>/notes/a%20b/file.md</href><propstat><prop><resourcetype/></prop><status>HTTP/1.1 200 OK</status></propstat></response></multistatus>"#;
            let dir = r#"<multistatus xmlns="DAV:"><response><href>/notes/a%20b/sub/</href><propstat><prop><resourcetype><collection/></resourcetype></prop></propstat></response></multistatus>"#;
            let fake = r#"<multistatus xmlns="DAV:"><response><href>/notes/a%20b/fake.md</href><propstat><prop><resourcetype><collection/></resourcetype></prop></propstat></response></multistatus>"#;
            for (verb, name, header, code, content) in [
                ("PROPFIND", "", "depth: 1", 207, listing),
                ("MKCOL", "sub/", "if-none-match: *", 201, ""),
                ("PUT", "file.md", "if-none-match: *", 412, ""),
                ("PROPFIND", "fake.md", "depth: 0", 207, fake),
                ("PROPFIND", "file.md", "depth: 0", 207, file),
                ("DELETE", "file.md", "if-match: \"v1\"", 204, ""),
                ("PROPFIND", "sub/", "depth: 0", 207, dir),
                ("MOVE", "sub/", "overwrite: f", 412, ""),
                ("PROPFIND", "sub/", "depth: 0", 207, dir),
                ("MOVE", "sub/", "overwrite: f", 201, ""),
            ] {
                let (mut conn, _) = server.accept().unwrap();
                conn.set_read_timeout(Some(Duration::from_secs(4))).unwrap();
                let mut r = BufReader::new(&conn);
                let mut headers = String::new();
                while !headers.ends_with("\r\n\r\n") {
                    assert!(r.read_line(&mut headers).unwrap() > 0);
                }
                assert!(headers.starts_with(&format!("{verb} /notes/a%20b/{name} HTTP/")));
                let headers = headers.to_lowercase();
                assert!(headers.contains(header));
                if verb == "MOVE" {
                    assert!(headers.contains(&format!("destination: {base}new/")));
                }
                let size = headers
                    .lines()
                    .find_map(|l| l.strip_prefix("content-length: "))
                    .unwrap_or("0")
                    .parse()
                    .unwrap();
                r.read_exact(&mut vec![0; size]).unwrap();
                write!(conn,"HTTP/1.1 {code} Test\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{content}",content.len()).unwrap();
            }
        });
        tauri::async_runtime::block_on(async {
            assert_eq!(
                dav.entries("a b").await.unwrap(),
                [("file.md".to_owned(), false), ("sub".to_owned(), true)]
            );
            dav.mkdir("a b/sub").await.unwrap();
            assert!(dav.put("a b/file.md", "new", None).await.is_err());
            assert!(dav.delete("a b/fake.md", "\"v1\"").await.is_err());
            assert!(dav.delete("a b/file.md", "*").await.is_err());
            dav.delete("a b/file.md", "\"v1\"").await.unwrap();
            assert!(dav.rename_dir("a b/sub", "new").await.is_err());
            dav.rename_dir("a b/sub", "new").await.unwrap();
        });
        peer.join().unwrap();
    }
}
#[cfg(test)]
mod integration {
    use super::*;
    use crate::quick_clip::locations::{Locations, Mode, Preferences};
    use std::io::{BufRead, BufReader, Read, Write};
    use std::net::TcpListener;

    #[test]
    fn remote_read_write_conflict_and_priority() {
        let socket = TcpListener::bind("127.0.0.1:0").unwrap();
        let base = Url::parse(&format!("http://{}/notes/", socket.local_addr().unwrap())).unwrap();
        let peer = std::thread::spawn(move || {
            for (method, status, content) in [
                (
                    "PROPFIND",
                    "207 Multi-Status",
                    r#"<multistatus xmlns="DAV:"><response><href>/notes/a.md</href></response></multistatus>"#,
                ),
                ("GET", "200 OK", "old"),
                ("PUT", "412 Precondition Failed", ""),
                ("PUT", "201 Created", ""),
                ("PUT", "503 Service Unavailable", ""),
                ("PUT", "201 Created", ""),
                ("PUT", "403 Forbidden", ""),
            ] {
                let (mut conn, _) = socket.accept().unwrap();
                conn.set_read_timeout(Some(Duration::from_secs(4))).unwrap();
                let mut r = BufReader::new(&conn);
                let mut line = String::new();
                r.read_line(&mut line).unwrap();
                assert!(line.starts_with(&format!("{method} /notes/")));
                let mut headers = String::new();
                while !headers.ends_with("\r\n\r\n") {
                    assert!(r.read_line(&mut headers).unwrap() > 0);
                }
                let headers = headers.to_lowercase();
                assert!(headers.contains("authorization: basic "));
                if method == "PROPFIND" {
                    assert!(headers.contains("depth: 1"))
                }
                let size = headers
                    .lines()
                    .find_map(|l| l.strip_prefix("content-length: "))
                    .unwrap_or("0")
                    .parse()
                    .unwrap();
                let mut data = vec![0; size];
                r.read_exact(&mut data).unwrap();
                if method == "PUT" {
                    if status.starts_with("412") {
                        assert!(headers.contains("if-match: \"v1\""))
                    } else {
                        assert!(headers.contains("if-none-match: *"));
                        assert_eq!(data, b"note")
                    }
                }
                write!(conn,"HTTP/1.1 {status}\r\nETag: \"v1\"\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{content}",content.len()).unwrap();
            }
        });
        tauri::async_runtime::block_on(async {
            let dav = Dav {
                library: None,
                storage_only: Default::default(),
                base,
                client: Client::builder()
                    .no_proxy()
                    .timeout(Duration::from_secs(4))
                    .build()
                    .unwrap(),
                user: "test".into(),
                password: "test".into(),
            };
            assert_eq!(dav.list().await.unwrap(), ["a.md"]);
            let (old, etag, _) = dav.read("a.md").await.unwrap();
            assert_eq!(old, "old");
            assert!(dav.put("a.md", "new", Some(&etag)).await.is_err());
            let tmp = tempfile::tempdir().unwrap();
            let mut loc = Locations {
                prefs: Preferences {
                    mode: Mode::NasFirst,
                    ..Default::default()
                },
                local: tmp.path().to_owned(),
                nas: Some(dav),
            };
            assert_eq!(loc.save("note").await.unwrap(), "已保存到NAS");
            assert_eq!(std::fs::read_dir(&loc.local).unwrap().count(), 0);
            assert!(loc.save("note").await.unwrap().contains("已改存到本地"));
            loc.prefs.mode = Mode::LocalFirst;
            assert_eq!(loc.save("note").await.unwrap(), "已保存到本地");
            assert_eq!(std::fs::read_dir(&loc.local).unwrap().count(), 2);
            loc.local = std::fs::read_dir(&loc.local)
                .unwrap()
                .next()
                .unwrap()
                .unwrap()
                .path();
            assert!(loc.save("note").await.unwrap().contains("已改存到NAS"));
            assert!(loc.save("note").await.is_err());
            loc.prefs.mode = Mode::Nas;
            loc.nas = None;
            assert!(loc.save("note").await.is_err());
        });
        peer.join().unwrap();
    }
}
