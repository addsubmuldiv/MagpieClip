use uiautomation::{
    core::UIAutomation,
    patterns::{UILegacyIAccessiblePattern, UIValuePattern},
    types::ControlType,
    UIElement,
};

// 浏览器首次启用辅助功能时，有时先返回外层 Pane，随后才暴露选区所在的 Document。
pub(super) fn clip_focus(aut: &UIAutomation, browser: bool) -> Option<UIElement> {
    let mut focus = aut.get_focused_element().ok()?;
    if browser {
        for delay in [50, 80] {
            if focus.get_control_type().ok() != Some(ControlType::Pane) {
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(delay));
            focus = aut.get_focused_element().ok()?;
        }
    }
    Some(focus)
}

// 从焦点所在文档取地址。不要遍历全窗口，避免选到侧栏、其他标签或正文中的链接。
pub(super) fn document_url(aut: &UIAutomation, focus: &UIElement) -> Option<String> {
    let walker = aut.get_control_view_walker().ok()?;
    let mut node = focus.clone();
    for _ in 0..40 {
        match node.get_control_type().ok()? {
            ControlType::Document => {
                let value = node
                    .get_pattern::<UIValuePattern>()
                    .and_then(|p| p.get_value());
                let legacy = || {
                    node.get_pattern::<UILegacyIAccessiblePattern>()
                        .and_then(|p| p.get_value())
                };
                for url in [value, legacy()].into_iter().flatten() {
                    if url.starts_with("https://") || url.starts_with("http://") {
                        return Some(url);
                    }
                }
            }
            ControlType::Window => break,
            _ => {}
        }
        node = walker.get_parent(&node).ok()?;
    }
    None
}
