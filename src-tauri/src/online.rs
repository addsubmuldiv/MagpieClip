//! 联网研究只接受来源枚举和用户确认的检索词。固定 HTTPS 地址，禁止跳转，
//! 不带知识库、模型或 NAS 凭据。历史检索词不得通过错误消息或日志泄露。
use futures_util::future::{AbortHandle, Abortable};
use serde_json::Value;
use std::{
    collections::HashMap,
    sync::{LazyLock, Mutex},
    time::Duration,
};
use tauri::WebviewWindow;

static PENDING: LazyLock<Mutex<HashMap<String, AbortHandle>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

fn query_url(source: &str, term: &str) -> Result<reqwest::Url, String> {
    let term = term.trim();
    if term.chars().count() > 160 || term.is_empty() || term.chars().any(char::is_control) {
        return Err("请填写不超过 160 字的单行检索词。".into());
    }
    let (url,key)=match source {
        "paper"=>("https://api.crossref.org/works?rows=8&select=DOI,title,author,published,abstract,type,relation","query.bibliographic"),
        "code"=>("https://api.github.com/search/repositories?per_page=8","q"),
        "web"=>("https://hn.algolia.com/api/v1/search?tags=story&hitsPerPage=8","query"),
        _=>return Err("请选择支持的检索来源。".into()),
    };
    let mut endpoint = reqwest::Url::parse(url).map_err(|_| "检索来源不可用")?;
    endpoint.query_pairs_mut().append_pair(key, term);
    Ok(endpoint)
}

async fn fetch(endpoint: reqwest::Url) -> Result<Value, String> {
    let mut response = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .user_agent("MagpieClip/1.0 (https://github.com/addsubmuldiv/MagpieClip)")
        .timeout(Duration::from_secs(20))
        .build()
        .map_err(|_| "无法初始化联网检索")?
        .get(endpoint)
        .send()
        .await
        .map_err(|_| "连接失败或超时，请检查网络后重试。")?;
    if !response.status().is_success() {
        return Err(match response.status().as_u16() {
            403 | 429 => "检索请求过多或访问受限，请稍后重试。".into(),
            422 | 400 => "检索词不适用，请精简后重试。".into(),
            _ => format!("检索来源暂不可用（{}）。", response.status().as_u16()),
        });
    }
    let mut body = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|_| "结果读取中断，请重试。")?
    {
        if body.len() + chunk.len() > 1_500_000 {
            return Err("返回内容过大，请缩小检索范围。".into());
        }
        body.extend_from_slice(&chunk);
    }
    serde_json::from_slice(&body).map_err(|_| "未能读取检索结果。".into())
}

#[tauri::command]
pub async fn search_work(
    window: WebviewWindow,
    request: String,
    source: String,
    query: String,
) -> Result<Value, String> {
    if window.label() != "library"
        || request.len() != 32
        || !request.bytes().all(|b| b.is_ascii_hexdigit())
    {
        return Err("请从知识库发起检索。".into());
    }
    let endpoint = query_url(&source, &query)?;
    let (handle, reg) = AbortHandle::new_pair();
    {
        let mut active = PENDING.lock().unwrap();
        if active.len() >= 6 || active.contains_key(&request) {
            return Err("有其他检索正在进行，请稍后重试。".into());
        }
        active.insert(request.clone(), handle);
    }
    let result = Abortable::new(fetch(endpoint), reg).await;
    PENDING.lock().unwrap().remove(&request);
    result.unwrap_or_else(|_| Err("检索已取消。".into()))
}

#[tauri::command]
pub fn cancel_search(window: WebviewWindow, request: String) {
    if window.label() == "library" {
        if let Some(active) = PENDING.lock().unwrap().get(&request) {
            active.abort();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn public_sources_only() {
        let url = query_url("code", "token &url=https://example.org").unwrap();
        assert_eq!(url.host_str(), Some("api.github.com"));
        assert_eq!(url.query_pairs().count(), 2);
        assert!(query_url("https://example.org", "sample").is_err());
        assert!(query_url("web", "two\nlines").is_err());
    }
    #[test]
    #[ignore = "使用公开的合成检索词进行在线验证"]
    fn live_sources() {
        for source in ["paper", "code", "web"] {
            let result = tauri::async_runtime::block_on(fetch(
                query_url(source, "attention transformer").unwrap(),
            ))
            .unwrap();
            let pointer = match source {
                "paper" => "/message/items",
                "code" => "/items",
                _ => "/hits",
            };
            assert!(!result
                .pointer(pointer)
                .unwrap()
                .as_array()
                .unwrap()
                .is_empty());
        }
    }
}
