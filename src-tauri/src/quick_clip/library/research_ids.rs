//! 无内嵌 ID 的老笔记以首次索引时的版本为 ID。两个位置首次索引的时间不同，
//! 因此只在同步边界改写文档引用，保留各自的索引、快照以及引文记录的版本。
use super::*;
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet};

const AMBIGUOUS: &str = "研究资料的文档编号存在冲突，请刷新两端知识库后重试。";
const INVALID: &str = "研究资料索引格式异常，请检查 state.md。";
type Table = BTreeMap<String, String>;

#[derive(Default)]
pub(super) struct Ids {
    upload: Table,
    download: Table,
}

#[derive(Default)]
struct Index {
    active: BTreeMap<String, (String, String)>,
    reserved: BTreeSet<String>,
}

fn body(raw: &str) -> Option<&str> {
    let (_, rest) = raw.split_once("\n~~~json")?;
    let json = rest
        .strip_prefix("\r\n")
        .or_else(|| rest.strip_prefix('\n'))?;
    json.trim_end().strip_suffix("\n~~~")
}

fn index(raw: Option<&str>, nas: bool) -> Result<Index, String> {
    let mut out = Index::default();
    let Some(raw) = raw else { return Ok(out) };
    let state: Value = serde_json::from_str(body(raw).ok_or(INVALID)?).map_err(|_| INVALID)?;
    if state["format"] != 1 {
        return Err(INVALID.into());
    }
    let prefix = if nas { "nas:" } else { "local:" };
    for row in state["records"].as_array().ok_or(INVALID)? {
        let id = row["id"].as_str().ok_or(INVALID)?;
        if !out.reserved.insert(id.to_owned()) {
            return Err(AMBIGUOUS.into());
        }
        if !row["active"].as_bool().ok_or(INVALID)? {
            continue;
        }
        let path = row["name"]
            .as_str()
            .and_then(|s| s.strip_prefix(prefix))
            .ok_or(INVALID)?;
        let source = match &row["sourceId"] {
            Value::Null => "",
            v => v.as_str().ok_or(INVALID)?,
        };
        if out
            .active
            .insert(path.to_owned(), (id.to_owned(), source.to_owned()))
            .is_some()
        {
            return Err(AMBIGUOUS.into());
        }
    }
    Ok(out)
}

impl Ids {
    pub(super) async fn load(
        loc: &Locations,
        hashes: &BTreeMap<String, String>,
    ) -> Result<Self, String> {
        let path = ".magpieclip-research/state.md";
        let local = research::load(loc, false, path).await?;
        let nas = research::load(loc, true, path).await?;
        Self::build(
            index(local.as_deref(), false)?,
            index(nas.as_deref(), true)?,
            hashes,
        )
    }

    fn build(local: Index, nas: Index, hashes: &Table) -> Result<Self, String> {
        let mut ids = Self::default();
        for (path, version) in hashes {
            let a = local.active.get(path);
            let b = nas.active.get(path);
            if a.is_none() && b.is_none() {
                continue;
            }
            let mut source = None;
            for (_, s) in [a, b].into_iter().flatten() {
                if !s.is_empty() && source.replace(s).is_some_and(|prev| prev != s) {
                    return Err(AMBIGUOUS.into());
                }
            }
            // 新位置尚未生成索引时，沿用 mapDocuments 的候选编号规则。
            let candidate = source.unwrap_or(version);
            let pair = |idx: &Index| match idx.active.get(path) {
                Some((id, _)) => Ok(id.clone()),
                None if idx.reserved.contains(candidate) => Err(AMBIGUOUS),
                None => Ok(candidate.clone()),
            };
            let from = pair(&local)?;
            let to = pair(&nas)?;
            if ids.upload.insert(from.clone(), to.clone()).is_some()
                || ids.download.insert(to, from).is_some()
            {
                return Err(AMBIGUOUS.into());
            }
        }
        ids.upload.retain(|a, b| a != b);
        ids.download.retain(|a, b| a != b);
        Ok(ids)
    }

    pub(super) fn translate(&self, file: &str, raw: &str, to_nas: bool) -> Result<String, String> {
        research_merge::validate(file, raw)?;
        let map = if to_nas { &self.upload } else { &self.download };
        if map.is_empty() {
            return Ok(raw.to_owned());
        }
        let json = body(raw).ok_or(INVALID)?;
        let mut data: Value = serde_json::from_str(json).map_err(|_| INVALID)?;
        let original = data.clone();
        if file == "schema.md" {
            for key in ["assign", "classified", "dismissed", "rejected"] {
                change_keys(&mut data, key, map)?;
            }
            if let Some(dismissed) = data.get_mut("dismissed").and_then(Value::as_object_mut) {
                for peers in dismissed.values_mut() {
                    change_list(peers, map)
                }
            }
            // ignored 是推荐概念编号；assign、rejected 的值均为课题编号。
            for topic in rows(&mut data, "topics") {
                for field in ["includeIds", "skipIds"] {
                    if let Some(ids) = topic.get_mut(field) {
                        change_list(ids, map)
                    }
                }
            }
            for claim in rows(&mut data, "claims") {
                change_sources(claim, map)
            }
        } else {
            change_keys(&mut data, "actions", map)?;
            for h in rows(&mut data, "hypotheses") {
                change(&mut h["doc"], map);
                change_sources(h, map);
                for e in rows(h, "evidence") {
                    if let Some(source) = e.get_mut("source") {
                        change(&mut source["id"], map)
                    }
                }
            }
            for a in rows(&mut data, "analyses") {
                change(&mut a["id"], map);
                for item in rows(a, "items") {
                    change_sources(item, map)
                }
            }
        }
        if data == original {
            return Ok(raw.to_owned());
        }
        let updated = serde_json::to_string_pretty(&data).map_err(|_| INVALID)?;
        let result = raw.replacen(json, &updated, 1);
        research_merge::validate(file, &result)?;
        Ok(result)
    }
}

fn rows<'a>(value: &'a mut Value, key: &str) -> &'a mut [Value] {
    value
        .get_mut(key)
        .and_then(Value::as_array_mut)
        .map(Vec::as_mut_slice)
        .unwrap_or_default()
}
fn change(value: &mut Value, map: &Table) {
    if let Some(new) = value.as_str().and_then(|id| map.get(id)) {
        *value = Value::String(new.clone())
    }
}
fn change_list(value: &mut Value, map: &Table) {
    if let Some(arr) = value.as_array_mut() {
        for v in arr {
            change(v, map)
        }
    }
}
fn change_sources(item: &mut Value, map: &Table) {
    for source in rows(item, "sources") {
        change(&mut source["id"], map)
    }
}
fn change_keys(data: &mut Value, key: &str, map: &Table) -> Result<(), String> {
    let Some(entries) = data.get_mut(key).and_then(Value::as_object_mut) else {
        return Ok(());
    };
    for (k, v) in std::mem::take(entries) {
        let new = if key == "actions" {
            action(&k, map)
        } else {
            map.get(&k).cloned().unwrap_or(k)
        };
        if entries.insert(new, v).is_some() {
            return Err(AMBIGUOUS.into());
        }
    }
    Ok(())
}

// feed-store.js 的事件键为 种类:文档:版本:附加标识。仅下面两种标识还含文档引用。
fn action(key: &str, map: &Table) -> String {
    let mut fields = key.splitn(4, ':');
    let (Some(kind), Some(doc), Some(version), Some(stamp)) =
        (fields.next(), fields.next(), fields.next(), fields.next())
    else {
        return key.to_owned();
    };
    let translate = |s: &str| map.get(s).cloned().unwrap_or_else(|| s.to_owned());
    let stamp = if !stamp.is_empty() && matches!(kind, "证据待复核" | "跨课题启发") {
        let mut pairs = stamp
            .split(',')
            .map(|pair| match pair.split_once(':') {
                Some((id, ver)) => format!("{}:{ver}", translate(id)),
                None => pair.to_owned(),
            })
            .collect::<Vec<_>>();
        if kind == "跨课题启发" {
            pairs.sort()
        }
        pairs.join(",")
    } else {
        stamp.to_owned()
    };
    format!("{kind}:{}:{version}:{stamp}", translate(doc))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn raw(data: &Value) -> String {
        format!("# 研究资料\n\n~~~json\n{data}\n~~~\n")
    }
    fn parse(raw: &str) -> Value {
        serde_json::from_str(body(raw).unwrap()).unwrap()
    }
    fn records(nas: bool, rows: Value) -> Index {
        index(Some(&raw(&json!({"format":1,"records":rows}))), nas).unwrap()
    }
    fn aliases() -> Ids {
        let local = records(
            false,
            json!([
                {"active":true,"name":"local:f/a.md","id":"old","sourceId":"","version":"prev"},
                {"active":true,"name":"local:b.md","id":"b","sourceId":"embedded"},
                {"active":true,"name":"local:c.md","id":"c"}
            ]),
        );
        let remote = records(
            true,
            json!([{"active":true,"name":"nas:c.md","id":"stored"}]),
        );
        let hashes = Table::from([
            ("f/a.md".into(), "new".into()),
            ("b.md".into(), "v2".into()),
            ("c.md".into(), "v3".into()),
        ]);
        Ids::build(local, remote, &hashes).unwrap()
    }
    #[test]
    fn local_and_nas_rules_round_trip_with_old_ids() {
        let ids = aliases();
        let input = json!({
            "format":1,"topics":[{"id":"old","title":"old","question":"","terms":[],"exclude":[],"includeIds":["old","b"],"skipIds":["c"]}],
            "assign":{"old":["old"]},"classified":{"old":"old:old"},"rejected":{"old":["old"]},
            "ignored":["old"],"dismissed":{"old":["b","c"]},
            "claims":[{"id":"old","kind":"研究报告","text":"old","sources":[{"id":"old","version":"old","quote":"old"}],
                "report":{"topic":"old","title":"old","at":"now","experiments":[]}}]
        });
        let on_nas = ids.translate("schema.md", &raw(&input), true).unwrap();
        let v = parse(&on_nas);
        assert_eq!(v["topics"][0]["includeIds"], json!(["new", "embedded"]));
        assert_eq!(v["topics"][0]["skipIds"], json!(["stored"]));
        assert_eq!(v["assign"]["new"], json!(["old"]));
        assert_eq!(v["classified"]["new"], "old:old");
        assert_eq!(v["ignored"], input["ignored"]);
        assert_eq!(v["rejected"]["new"], json!(["old"]));
        assert_eq!(v["dismissed"]["new"], json!(["embedded", "stored"]));
        assert_eq!(
            v["claims"][0]["sources"][0],
            json!({"id":"new","version":"old","quote":"old"})
        );
        assert_eq!(v["claims"][0]["report"], input["claims"][0]["report"]);
        assert_eq!(
            parse(&ids.translate("schema.md", &on_nas, false).unwrap()),
            input
        );
    }
    #[test]
    fn translates_document_references_inside_events_and_evidence_only() {
        let ids = aliases();
        let source = json!({"id":"old","version":"old","quote":"old"});
        let input = json!({
            "format":1,"actions":{"跨课题启发:old:old:b:old,old:prev":{"state":"read"},
                "证据待复核:c:old:old:old,b:v2":{"state":"ignored"},"假设出现反证:old:old:old:b":{"state":"read"}},
            "muted":["old"],"hypotheses":[{"id":"old","doc":"old","status":"待验证","text":"old","topics":["old"],
                "sources":[source],"evidence":[{"id":"old","title":"old","kind":"反对","source":source}]}],
            "analyses":[{"id":"c","version":"old","items":[{"kind":"","reason":"","limit":"","hypothesis":"","experiment":"","sources":[source]}]}]
        });
        let on_nas = ids.translate("feed.md", &raw(&input), true).unwrap();
        let v = parse(&on_nas);
        assert_eq!(
            v["actions"]["跨课题启发:new:old:embedded:old,new:prev"]["state"],
            "read"
        );
        assert_eq!(
            v["actions"]["证据待复核:stored:old:new:old,embedded:v2"]["state"],
            "ignored"
        );
        assert_eq!(v["actions"]["假设出现反证:new:old:old:b"]["state"], "read");
        assert_eq!(v["hypotheses"][0]["doc"], "new");
        assert_eq!(v["hypotheses"][0]["id"], "old");
        assert_eq!(v["hypotheses"][0]["evidence"][0]["source"]["id"], "new");
        assert_eq!(v["analyses"][0]["id"], "stored");
        assert_eq!(v["analyses"][0]["items"][0]["sources"][0]["id"], "new");
        assert_eq!(
            parse(&ids.translate("feed.md", &on_nas, false).unwrap()),
            input
        );
    }
    #[test]
    fn rejects_ambiguous_ids_and_preserves_unchanged_bytes() {
        let local = records(
            false,
            json!([{"active":true,"id":"a","name":"local:a.md"},{"active":true,"id":"b","name":"local:b.md"}]),
        );
        let hashes = Table::from([
            ("a.md".into(), "same".into()),
            ("b.md".into(), "same".into()),
        ]);
        assert!(Ids::build(local, Index::default(), &hashes).is_err());
        let ids = aliases();
        let conflict = raw(&json!({"format":1,"topics":[],"assign":{"old":[],"new":[]}}));
        assert!(ids.translate("schema.md", &conflict, true).is_err());
        let empty = raw(&json!({"format":1,"topics":[],"assign":{}})).replace('\n', "\r\n");
        assert_eq!(ids.translate("schema.md", &empty, true).unwrap(), empty);
    }
}
