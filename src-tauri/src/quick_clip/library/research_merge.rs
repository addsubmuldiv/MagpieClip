//! 同步研究规则和用户决策，不复制各设备的索引。以共同版本为准判断编辑和删除，
//! 同时修改同一记录时停止写入。唯一需要拆开的记录是可在不同设备上追加实验的假设。
use serde_json::{Map, Value};
use std::collections::{BTreeMap, BTreeSet};

fn id(v: &Value) -> bool {
    v.as_str().is_some_and(|s| {
        (1..=100).contains(&s.len())
            && s.bytes()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'_' | b'-'))
    })
}
fn strings(v: &Value) -> bool {
    v.as_array().is_some_and(|a| a.iter().all(Value::is_string))
}
fn text(v: &Value, fields: &[&str]) -> bool {
    fields.iter().all(|k| v[*k].is_string())
}
fn optional(v: &Value, k: &str, f: impl FnOnce(&Value) -> bool) -> bool {
    v.get(k).map(f).unwrap_or(true)
}
fn rows(v: &Value, check: impl Fn(&Value) -> bool) -> bool {
    v.as_array().is_some_and(|a| a.iter().all(check))
}
fn source(v: &Value) -> bool {
    id(&v["id"]) && text(v, &["version", "quote"])
}
fn sources(v: &Value) -> bool {
    v["sources"]
        .as_array()
        .is_some_and(|a| !a.is_empty() && a.iter().all(source))
}

// 分析结果按资料和版本寻址，同一资料可保留多个历史版本。其他记录的 ID 唯一。
fn row_key<'a>(key: &str, row: &'a Value) -> (&'a str, &'a str) {
    (
        row["id"].as_str().unwrap_or_default(),
        if key == "analyses" {
            row["version"].as_str().unwrap_or_default()
        } else {
            ""
        },
    )
}
fn records(v: &Value, key: &str, check: impl Fn(&Value) -> bool) -> bool {
    let mut seen = BTreeSet::new();
    v.as_array().is_some_and(|a| {
        a.iter()
            .all(|r| id(&r["id"]) && seen.insert(row_key(key, r)) && check(r))
    })
}
fn schema(v: &Value) -> bool {
    let topics = items(v.get("topics"))
        .iter()
        .filter_map(|t| t["id"].as_str())
        .collect::<BTreeSet<_>>();
    records(&v["topics"], "topics", |t| {
        t["title"].as_str().is_some_and(|s| !s.trim().is_empty())
            && t["question"].is_string()
            && strings(&t["terms"])
            && strings(&t["exclude"])
            && ["auto", "cross"]
                .iter()
                .all(|k| optional(t, k, Value::is_boolean))
            && ["skipIds", "includeIds"]
                .iter()
                .all(|k| optional(t, k, strings))
    }) && v["assign"].is_object()
        && ["assign", "dismissed", "rejected", "classified"]
            .iter()
            .all(|k| {
                optional(v, k, |m| {
                    m.as_object().is_some_and(|map| {
                        map.iter().all(|(key, value)| {
                            id(&Value::String(key.clone()))
                                && match *k {
                                    "classified" => value.is_string(),
                                    // 一端删除课题，另一端给它新增归属时不能生成无效引用。
                                    "assign" => rows(value, |t| {
                                        t.as_str().is_some_and(|id| topics.contains(id))
                                    }),
                                    _ => strings(value),
                                }
                        })
                    })
                })
            })
        && optional(v, "ignored", strings)
        && optional(v, "claims", |a| {
            records(a, "claims", |c| {
                text(c, &["text", "kind"])
                    && sources(c)
                    && optional(c, "report", |r| {
                        id(&r["topic"])
                            && text(r, &["title", "at"])
                            && rows(&r["experiments"], |e| {
                                text(e, &["id", "hypothesis", "title", "text"])
                            })
                    })
            })
        })
}
fn feed(v: &Value) -> bool {
    strings(&v["muted"])
        && v["actions"].as_object().is_some_and(|m| {
            m.values().all(|a| match a["state"].as_str() {
                Some("ignored" | "read") => true,
                Some("snoozed") => a["until"].is_number(),
                _ => false,
            })
        })
        && records(&v["hypotheses"], "hypotheses", |h| {
            id(&h["doc"])
                && h["text"].is_string()
                && strings(&h["topics"])
                && sources(h)
                && matches!(
                    h["status"].as_str(),
                    Some("待验证" | "已搁置" | "已记录结果")
                )
                && optional(h, "restart", Value::is_string)
                && optional(h, "history", |a| {
                    rows(a, |e| e["at"].is_number() && e["status"].is_string())
                })
                && optional(h, "experiments", |a| {
                    records(a, "experiments", |e| {
                        e["title"].is_string() && e["at"].is_number()
                    })
                })
                && optional(h, "evidence", |a| {
                    records(a, "evidence", |e| {
                        e["title"].is_string()
                            && matches!(e["kind"].as_str(), Some("支持" | "反对" | "待判断"))
                            && optional(e, "source", source)
                    })
                })
        })
        && records(&v["analyses"], "analyses", |r| {
            r["version"].is_string()
                && rows(&r["items"], |i| {
                    text(i, &["kind", "reason", "limit", "hypothesis", "experiment"]) && sources(i)
                })
        })
}
fn valid(file: &str, v: &Value) -> bool {
    v["format"] == 1
        && match file {
            "schema.md" => schema(v),
            "feed.md" => feed(v),
            _ => false,
        }
}
fn parse(file: &str, raw: &str) -> Result<Value, String> {
    let error = || format!("{file} 格式或版本无效，请检查研究数据。");
    let (_, body) = raw.split_once("\n~~~json").ok_or_else(error)?;
    let json = body
        .strip_prefix("\r\n")
        .or_else(|| body.strip_prefix('\n'))
        .and_then(|body| body.trim_end().strip_suffix("\n~~~"))
        .ok_or_else(error)?;
    let value: Value = serde_json::from_str(json).map_err(|_| error())?;
    if !valid(file, &value) {
        return Err(error());
    }
    Ok(value)
}
pub(super) fn validate(file: &str, raw: &str) -> Result<(), String> {
    parse(file, raw).map(|_| ())
}

type Versions<'a> = [Option<&'a Value>; 3];

// 外层 None 表示需要进一步合并，内层 None 表示该字段已被有依据地移除。
fn resolved([base, local, remote]: Versions<'_>) -> Option<Option<&Value>> {
    if local == remote || base == remote {
        Some(local)
    } else if base == local {
        Some(remote)
    } else {
        None
    }
}
fn conflict(field: &str) -> String {
    let name = match field {
        "topics" => "课题",
        "claims" => "观点或报告",
        "hypotheses" => "假设",
        "experiments" => "实验记录",
        "evidence" => "证据",
        "analyses" => "分析结果",
        "actions" => "动态处理状态",
        "assign" => "课题归属",
        _ => "研究记录",
    };
    format!("两端对同一{name}的修改不一致，请核对两侧内容。")
}
fn items(v: Option<&Value>) -> &[Value] {
    v.and_then(Value::as_array)
        .map(Vec::as_slice)
        .unwrap_or_default()
}
fn merge_rows(key: &str, versions: Versions<'_>) -> Result<Value, String> {
    let maps = versions.map(|v| {
        items(v)
            .iter()
            .map(|r| (row_key(key, r), r))
            .collect::<BTreeMap<_, _>>()
    });
    let mut seen = BTreeSet::new();
    let mut out = vec![];
    // 保留本地顺序，随后加入从另一端收到的新记录。
    for row in items(versions[1]).iter().chain(items(versions[2])) {
        let k = row_key(key, row);
        if !seen.insert(k) {
            continue;
        }
        let changes = maps.each_ref().map(|m| m.get(&k).copied());
        if let Some(keep) = resolved(changes) {
            if let Some(value) = keep {
                out.push(value.clone());
            }
        } else if key == "hypotheses" && changes.iter().all(Option::is_some) {
            out.push(merge_object(key, changes)?);
        } else {
            return Err(conflict(key));
        }
    }
    Ok(Value::Array(out))
}
fn merge_set(versions: Versions<'_>) -> Value {
    let [base, local, remote] = versions.map(|v| {
        items(v)
            .iter()
            .filter_map(Value::as_str)
            .collect::<BTreeSet<_>>()
    });
    let mut seen = BTreeSet::new();
    Value::Array(
        items(versions[1])
            .iter()
            .chain(items(versions[2]))
            .filter(|v| {
                let s = v.as_str().unwrap_or_default();
                seen.insert(s) && (!base.contains(s) || (local.contains(s) && remote.contains(s)))
            })
            .cloned()
            .collect(),
    )
}
fn merge_history(versions: Versions<'_>) -> Result<Value, String> {
    let [base, local, remote] = versions.map(items);
    if !local.starts_with(base) || !remote.starts_with(base) {
        return Err(conflict("hypotheses"));
    }
    // 历史项没有 ID。保留公共前缀，按事件完整内容去重，不把同毫秒不同事件合为一条。
    let mut out = local.to_vec();
    let mut seen = BTreeMap::new();
    for item in &local[base.len()..] {
        *seen.entry(item.to_string()).or_insert(0_usize) += 1;
    }
    for item in &remote[base.len()..] {
        if let Some(n) = seen.get_mut(&item.to_string()).filter(|n| **n > 0) {
            *n -= 1;
        } else {
            out.push(item.clone());
        }
    }
    out[base.len()..].sort_by_key(|v| v["at"].as_i64());
    Ok(Value::Array(out))
}
fn merge_object(scope: &str, versions: Versions<'_>) -> Result<Value, String> {
    let mut out = Map::new();
    let keys = versions
        .iter()
        .filter_map(|v| v.and_then(Value::as_object))
        .flat_map(|m| m.keys())
        .collect::<BTreeSet<_>>();
    for key in keys {
        let delta = versions.map(|v| v.and_then(|item| item.get(key)));
        let value = if let Some(keep) = resolved(delta) {
            let Some(item) = keep else { continue };
            item.clone()
        } else {
            if delta[1].is_none() || delta[2].is_none() {
                return Err(conflict(scope));
            }
            match (scope, key.as_str()) {
                ("schema.md", "topics" | "claims")
                | ("feed.md", "hypotheses" | "analyses")
                | ("hypotheses", "experiments" | "evidence") => merge_rows(key, delta)?,
                ("schema.md", "ignored") | ("feed.md", "muted") | ("dismissed" | "rejected", _) => {
                    merge_set(delta)
                }
                ("schema.md", "assign" | "dismissed" | "rejected" | "classified")
                | ("feed.md", "actions") => merge_object(key, delta)?,
                ("hypotheses", "history") => merge_history(delta)?,
                _ => return Err(conflict(scope)),
            }
        };
        out.insert(key.clone(), value);
    }
    Ok(Value::Object(out))
}

pub(super) fn merge(
    file: &str,
    base: Option<&str>,
    local: Option<&str>,
    remote: Option<&str>,
) -> Result<Option<String>, String> {
    if base.is_some() && (local.is_none() || remote.is_none()) {
        return Err(format!(
            "{file} 已同步过，但现在缺失。请先检查两端的研究文件。"
        ));
    }
    let decode = |raw: Option<&str>| raw.map(|s| parse(file, s)).transpose();
    let values = [decode(base)?, decode(local)?, decode(remote)?];
    let versions = values.each_ref().map(Option::as_ref);
    let result = if let Some(v) = resolved(versions) {
        let Some(v) = v else { return Ok(None) };
        v.clone()
    } else {
        merge_object(file, versions)?
    };
    if !valid(file, &result) {
        return Err(format!("{file} 合并后未通过校验。"));
    }
    // 相同语义按 NAS 已有排版收敛，避免每台新设备都重新写一遍共享文件。
    if versions[2] == Some(&result) {
        return Ok(remote.map(str::to_owned));
    }
    if versions[1] == Some(&result) {
        return Ok(local.map(str::to_owned));
    }
    let title = if file == "schema.md" {
        "课题规则"
    } else {
        "研究动态"
    };
    let json = serde_json::to_string_pretty(&result).map_err(|_| "生成研究数据失败")?;
    Ok(Some(format!("# {title}\n\n~~~json\n{json}\n~~~\n")))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn raw(data: &Value) -> String {
        format!("# 研究数据\n\n~~~json\n{data}\n~~~\n")
    }
    fn topic(id: &str) -> Value {
        json!({"id":id,"title":id,"question":"","terms":[],"exclude":[]})
    }
    fn rules() -> Value {
        json!({"format":1,"topics":[topic("ai")],"assign":{"d":["ai"]}})
    }
    fn decisions() -> Value {
        json!({"format":1,"actions":{},"muted":[],"analyses":[],"hypotheses":[{
            "id":"h","doc":"d","topics":["ai"],"status":"待验证","text":"问题",
            "sources":[{"id":"d","version":"v","quote":"原文"}]
        }]})
    }
    fn combine(file: &str, base: &Value, local: &Value, remote: &Value) -> Result<Value, String> {
        let output = merge(
            file,
            Some(&raw(base)),
            Some(&raw(local)),
            Some(&raw(remote)),
        )?
        .unwrap();
        parse(file, &output)
    }
    #[test]
    fn first_pairing_does_not_replace_existing_rules_with_defaults() {
        let empty = raw(&json!({"format":1,"topics":[],"assign":{}}));
        let existing = raw(&rules()).replace('\n', "\r\n");
        let file = "schema.md";
        assert_eq!(merge(file, None, None, None).unwrap(), None);
        for initial in [None, Some(empty.as_str())] {
            let original = Some(existing.as_str());
            assert_eq!(
                merge(file, None, initial, original).unwrap().as_deref(),
                original
            );
            assert_eq!(
                merge(file, None, original, initial).unwrap().as_deref(),
                original
            );
        }
    }
    #[test]
    fn combines_topic_changes_and_manual_choices_by_identity() {
        let mut base = rules();
        base["ignored"] = json!(["old"]);
        let mut left = base.clone();
        left["topics"][0]["title"] = json!("更名");
        left["dismissed"] = json!({"d":["a"]});
        left["ignored"] = json!([]);
        let mut right = base.clone();
        right["topics"] = json!([topic("ai"), topic("test")]);
        right["assign"]["new"] = json!(["test"]);
        right["dismissed"] = json!({"d":["b"]});
        right["ignored"] = json!(["old", "new"]);
        let out = combine("schema.md", &base, &left, &right).unwrap();
        assert_eq!(out["topics"][0]["title"], "更名");
        assert_eq!(out["topics"][1]["id"], "test");
        assert_eq!(out["assign"], right["assign"]);
        assert_eq!(out["dismissed"]["d"], json!(["a", "b"]));
        assert_eq!(out["ignored"], json!(["new"]));
        right["topics"] = json!([]);
        right["assign"] = json!({});
        assert!(combine("schema.md", &base, &left, &right).is_err());
        left = base.clone();
        left["assign"]["new"] = json!(["ai"]);
        assert!(combine("schema.md", &base, &left, &right).is_err());
    }
    #[test]
    fn preserves_concurrent_experiments_and_history_on_retry() {
        let base = decisions();
        let append = |name: &str| {
            let mut data = base.clone();
            data["actions"][name] = json!({"state":"read"});
            data["hypotheses"][0]["experiments"] = json!([{"id":name,"title":name,"at":1}]);
            data["hypotheses"][0]["history"] = json!([{"status":"待验证","at":1,"comment":name}]);
            data
        };
        let left = append("mac");
        let mut right = append("win");
        let out = combine("feed.md", &base, &left, &right).unwrap();
        let hypothesis = &out["hypotheses"][0];
        assert_eq!(items(hypothesis.get("experiments")).len(), 2);
        assert_eq!(items(hypothesis.get("history")).len(), 2);
        assert_eq!(out["actions"].as_object().unwrap().len(), 2);
        assert_eq!(combine("feed.md", &base, &left, &out).unwrap(), out);
        right["hypotheses"][0]["experiments"][0]["id"] = json!("mac");
        assert!(combine("feed.md", &base, &left, &right).is_err());
    }
    #[test]
    fn rejects_conflicting_decisions_and_missing_or_invalid_files() {
        let base = decisions();
        let mut left = base.clone();
        let mut right = base.clone();
        left["actions"]["a"] = json!({"state":"read"});
        right["actions"]["a"] = json!({"state":"ignored"});
        assert!(combine("feed.md", &base, &left, &right).is_err());
        let original = raw(&base);
        assert!(merge("feed.md", Some(&original), None, Some(&original)).is_err());
        assert!(merge("feed.md", None, Some(&original), Some("broken")).is_err());
        let mut duplicate = rules();
        duplicate["topics"] = json!([topic("ai"), topic("ai")]);
        assert!(validate("schema.md", &raw(&duplicate)).is_err());
        assert!(validate(
            "schema.md",
            &raw(&json!({"format":2,"topics":[],"assign":{}}))
        )
        .is_err());
        assert!(validate("feed.md", &raw(&rules())).is_err());
    }
}
