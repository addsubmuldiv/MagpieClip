//! 模型目录只从设置窗口请求，不跟随重定向，也不向界面回传响应正文或密钥。
use reqwest::{Client, Url};
use serde_json::Value;
use std::time::Duration;

const INVALID: &str = "unavailable";
const LIMIT: usize = 12 * 1024 * 1024;
const CLAUDE: &str = "https://api.anthropic.com/v1";
const GEMINI: &str = "https://generativelanguage.googleapis.com/v1beta/openai";

fn endpoint(base: &str) -> Result<Url, &'static str> {
    let base = match base {
        GEMINI => "https://generativelanguage.googleapis.com/v1beta",
        "https://open.bigmodel.cn/api/v1" => "https://open.bigmodel.cn/api/paas/v4",
        other => other,
    };
    let url = Url::parse(&format!("{base}/models")).map_err(|_| INVALID)?;
    let local = matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"));
    if !(url.scheme() == "https" || (local && url.scheme() == "http"))
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return Err("address");
    }
    Ok(url)
}

fn parse_page(
    page: &Value,
    base: &str,
    ids: &mut Vec<String>,
) -> Result<Option<String>, &'static str> {
    let rows = page
        .get("data")
        .or_else(|| page.get("models"))
        .unwrap_or(page)
        .as_array()
        .ok_or(INVALID)?;
    for row in rows {
        if let Some(methods) = row["supportedGenerationMethods"].as_array() {
            if !methods.iter().any(|m| m == "generateContent") {
                continue;
            }
        }
        if let Some(outputs) = row["architecture"]["output_modalities"].as_array() {
            if !outputs.iter().any(|m| m == "text") {
                continue;
            }
        }
        let Some(raw) = row["id"]
            .as_str()
            .or_else(|| row["name"].as_str())
            .or_else(|| row.as_str())
        else {
            continue;
        };
        let id = if base == GEMINI {
            raw.strip_prefix("models/").unwrap_or(raw)
        } else {
            raw
        };
        if !id.is_empty() && id.len() <= 256 && !id.chars().any(char::is_control) {
            ids.push(id.to_owned());
        }
    }
    let cursor = if base == CLAUDE && page["has_more"] == true {
        Some(page["last_id"].as_str().ok_or(INVALID)?)
    } else if base == GEMINI {
        page["nextPageToken"].as_str()
    } else {
        None
    };
    Ok(cursor.filter(|v| !v.is_empty()).map(str::to_owned))
}

async fn fetch(base: &str, key: &str) -> Result<Vec<String>, &'static str> {
    let url = endpoint(base)?;
    let client = Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(12))
        .build()
        .map_err(|_| INVALID)?;
    let mut ids = Vec::new();
    let mut cursor = None::<String>;
    let mut remaining = LIMIT;
    for _ in 0..12 {
        let mut req = client.get(url.clone());
        if base == CLAUDE {
            req = req
                .header("x-api-key", key)
                .header("anthropic-version", "2023-06-01")
                .query(&[("limit", "100")]);
        } else if base == GEMINI {
            req = req
                .header("x-goog-api-key", key)
                .query(&[("pageSize", "1000")]);
        } else if !key.is_empty() {
            req = req.bearer_auth(key);
        }
        if let Some(token) = &cursor {
            req = req.query(&[(
                if base == CLAUDE {
                    "after_id"
                } else {
                    "pageToken"
                },
                token,
            )]);
        }
        let mut res = req.send().await.map_err(|_| INVALID)?;
        match res.status().as_u16() {
            200 => (),
            401 | 403 => return Err("denied"),
            _ => return Err(INVALID),
        }
        let mut bytes = Vec::new();
        while let Some(chunk) = res.chunk().await.map_err(|_| INVALID)? {
            remaining = remaining.checked_sub(chunk.len()).ok_or(INVALID)?;
            bytes.extend_from_slice(&chunk);
        }
        let page = serde_json::from_slice(&bytes).map_err(|_| INVALID)?;
        let next = parse_page(&page, base, &mut ids)?;
        if next.is_none() {
            return if ids.is_empty() {
                Err(INVALID)
            } else {
                Ok(ids)
            };
        }
        if next == cursor {
            return Err(INVALID);
        }
        cursor = next;
    }
    Err(INVALID)
}

#[tauri::command]
pub async fn list_ai_models(
    window: tauri::WebviewWindow,
    base_url: String,
    api_key: String,
) -> Result<Vec<String>, &'static str> {
    if window.label() != "main" {
        return Err("denied");
    }
    fetch(base_url.trim().trim_end_matches('/'), api_key.trim()).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn compatible_service_requests_only_the_model_directory() {
        use std::io::{BufRead, BufReader, Write};
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let base = format!("http://{}/v1", listener.local_addr().unwrap());
        let service = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let lines = BufReader::new(&stream)
                .lines()
                .map(Result::unwrap)
                .take_while(|line| !line.is_empty())
                .collect::<Vec<_>>();
            assert_eq!(lines[0], "GET /v1/models HTTP/1.1");
            assert!(lines
                .iter()
                .any(|line| line.eq_ignore_ascii_case("authorization: Bearer test")));
            let body = r#"{"data":[{"id":"new-model"}]}"#;
            write!(
                stream,
                "HTTP/1.1 200 OK\r\nContent-Length: {}\r\n\r\n{body}",
                body.len()
            )
            .unwrap();
        });
        let ids = tauri::async_runtime::block_on(fetch(&base, "test")).unwrap();
        service.join().unwrap();
        assert_eq!(ids, ["new-model"]);
    }

    #[test]
    fn catalogs_and_cursors() {
        let mut ids = Vec::new();
        let claude = json!({"data":[{"id":"claude"}],"has_more":true,"last_id":"claude"});
        assert_eq!(
            parse_page(&claude, CLAUDE, &mut ids).unwrap().unwrap(),
            "claude"
        );
        let gemini = json!({"models":[{"name":"models/flash","supportedGenerationMethods":["generateContent"]},{"name":"models/embed","supportedGenerationMethods":["embedContent"]}],"nextPageToken":"next"});
        assert_eq!(
            parse_page(&gemini, GEMINI, &mut ids).unwrap().unwrap(),
            "next"
        );
        let data = json!({"data":[{"id":"vendor/model"},{"id":"image","architecture":{"output_modalities":["image"]}}]});
        assert!(parse_page(&data, "", &mut ids).unwrap().is_none());
        assert_eq!(ids, ["claude", "flash", "vendor/model"]);
        assert!(parse_page(&json!({"error":"bad"}), "", &mut ids).is_err());
        assert!(endpoint("https://user@host/v1").is_err());
        assert!(endpoint("http://remote/v1").is_err());
        assert_eq!(endpoint(GEMINI).unwrap().path(), "/v1beta/models");
    }
}
