// 桌面与手机共用固定来源和日期范围。只接受授权范围内的短检索词。
pub fn query_url(source: &str, term: &str) -> Result<reqwest::Url, String> {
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

pub fn recent_url(source: &str, term: &str) -> Result<reqwest::Url, String> {
    let mut url = query_url(source, term)?;
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_err(|_| "请检查系统时间")?
        .as_secs() as i64;
    let from = now - 30 * 86400;
    let date = chrono::DateTime::from_timestamp(from, 0)
        .ok_or("请检查系统时间")?
        .date_naive();
    match source {
        "paper" => {
            url.query_pairs_mut()
                .append_pair("filter", &format!("from-pub-date:{date}"));
        }
        "code" => {
            url = query_url(source, &format!("{} pushed:>={date}", term.trim()))?;
        }
        "web" => {
            url.query_pairs_mut()
                .append_pair("numericFilters", &format!("created_at_i>={from}"));
        }
        _ => return Err("来源不可用".into()),
    }
    Ok(url)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn bounded_queries() {
        for (source, part) in [
            ("paper", "from-pub-date:"),
            ("code", "pushed:>="),
            ("web", "created_at_i>="),
        ] {
            let url = recent_url(source, "memory & cache").unwrap();
            assert!(url.query_pairs().any(|(_, v)| v.contains(part)));
            assert!(url.query_pairs().any(|(_, v)| v.contains("memory & cache")));
        }
        assert!(recent_url("external", "x").is_err());
        assert!(recent_url("code", "a\nb").is_err());
    }
}
