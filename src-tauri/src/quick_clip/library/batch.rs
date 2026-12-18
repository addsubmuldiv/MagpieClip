//! 每项都带原始版本和独立结果，失败时只允许重试尚未确认成功的项目。
//! 文件移动、覆盖和恢复仍走单条操作的校验路径。导出时整个批次只选择一次目录。
use super::*;
use std::collections::HashSet;

#[derive(Deserialize)]
pub struct Request {
    #[serde(flatten)]
    item: Item,
    tags: Option<Vec<String>>,
}

#[derive(Serialize)]
pub struct Outcome {
    name: String,
    result: Result<String, String>,
}

async fn one(
    loc: &Locations,
    action: &str,
    mut request: Request,
    target: &str,
    export: Option<&std::path::Path>,
    exported: &mut HashSet<String>,
) -> Result<String, String> {
    if action == "export" {
        let note = checked(loc, &request.item, action).await?;
        let original = trash_info(note.nas, &note.path).map(|(m, _)| m.original);
        let path = original
            .as_deref()
            .and_then(|s| s.split_once(':'))
            .map_or(note.path.as_str(), |(_, p)| p);
        let mut file = split(path).1.to_owned();
        if !exported.insert(file.to_lowercase()) {
            file = format!("{}-{file}", uuid::Uuid::new_v4());
        }
        attachments::export(loc, &note, export.ok_or("请先选择导出位置")?, &file).await?;
        return Ok(file);
    }
    if action == "tags" {
        let note = checked(loc, &request.item, "edit").await?;
        request.item.raw = Some(tagged(
            &note.raw,
            request.tags.as_deref().ok_or("缺少标签")?,
        )?);
    }
    apply(
        loc,
        if action == "tags" { "edit" } else { action },
        vec![request.item],
        target,
        None,
    )
    .await?
    .pop()
    .ok_or_else(|| "未能确认操作结果".to_string())
}

#[tauri::command]
pub async fn library_batch(
    app: AppHandle,
    window: WebviewWindow,
    dir: String,
    identity: String,
    action: String,
    items: Vec<Request>,
    target: String,
) -> Result<Vec<Outcome>, String> {
    check(&window)?;
    if !matches!(
        action.as_str(),
        "edit" | "tags" | "trash" | "restore" | "purge" | "move" | "export"
    ) {
        return Err("不支持这项批量操作".into());
    }
    let mut seen = HashSet::new();
    if items.is_empty() || items.iter().any(|r| !seen.insert(&r.item.name)) {
        return Err("请重新选择摘录".into());
    }
    let export = if action == "export" {
        let Some(f) = rfd::AsyncFileDialog::new()
            .set_title("导出 Markdown 到文件夹")
            .pick_folder()
            .await
        else {
            return Ok(vec![]);
        };
        Some(f.path().to_owned())
    } else {
        None
    };
    let loc = current(&app)?;
    if loc.label() != dir {
        return Err("目录已变化，请刷新".into());
    }
    check_writable(&loc, &identity)?;
    let mut results = Vec::with_capacity(items.len());
    let mut exported = HashSet::new();
    for request in items {
        let name = request.item.name.clone();
        let result = one(
            &loc,
            &action,
            request,
            &target,
            export.as_deref(),
            &mut exported,
        )
        .await;
        results.push(Outcome { name, result });
    }
    Ok(results)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn stale_file_does_not_block_other_trash_and_undo() {
        let root = tempfile::tempdir().unwrap();
        let loc = Locations {
            prefs: Default::default(),
            local: root.path().to_owned(),
            nas: None,
        };
        let request = |name: &str| Request {
            item: Item {
                name: name.into(),
                version: version("one"),
                raw: None,
            },
            tags: None,
        };
        local::put(&loc.local, "a.md", "changed", None).unwrap();
        local::put(&loc.local, "b.md", "one", None).unwrap();
        tauri::async_runtime::block_on(async {
            let mut names = HashSet::new();
            assert!(
                one(&loc, "trash", request("local:a.md"), "", None, &mut names)
                    .await
                    .is_err()
            );
            let trash = one(&loc, "trash", request("local:b.md"), "", None, &mut names)
                .await
                .unwrap();
            assert!(local::missing(&loc.local, "b.md").unwrap());
            one(&loc, "restore", request(&trash), "", None, &mut names)
                .await
                .unwrap();
            assert_eq!(local::read(&loc.local, "a.md").unwrap().0, "changed");
            assert_eq!(local::read(&loc.local, "b.md").unwrap().0, "one");
        });
    }
}
