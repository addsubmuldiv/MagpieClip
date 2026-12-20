//! AI 传输管道（ADR-03）：OpenAI 兼容协议 SSE → Tauri Channel。
//! 刻意保持"哑"——无任何 AI 逻辑；prompt/动作全部在 TS 层（docs/05）。

use futures_util::future::{AbortHandle, AbortRegistration, Abortable};
use futures_util::StreamExt;
use serde::Serialize;
use serde_json::{json, Value};
use std::time::Duration;
use std::{collections::BTreeMap, sync::Mutex};
use tauri::ipc::Channel;
use tauri::{AppHandle, WebviewWindow};

use crate::i18n::t;
use crate::settings;

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum AiEvent {
    Thinking,
    Delta { content: String },
    Done,
    Error { message: String },
}

// 任务已明确指定服务时不回落到其他服务，防止资料被发往用户没选的地方。
pub(crate) fn pick_provider<'a>(
    s: &'a settings::Settings,
    id: Option<&str>,
    task: Option<&str>,
) -> Result<Option<&'a settings::Provider>, String> {
    let chosen = id
        .filter(|v| !v.is_empty())
        .or_else(|| task.and_then(|k| s.ai_task_providers.get(k).map(String::as_str)));
    if let Some(id) = chosen.filter(|v| !v.is_empty()) {
        return s
            .providers
            .iter()
            .find(|p| p.id == id)
            .map(Some)
            .ok_or_else(|| "所选模型服务已删除，请在 AI 设置中重新选择。".into());
    }
    Ok(s.providers
        .iter()
        .find(|p| p.id == s.default_provider_id)
        .or_else(|| s.providers.first()))
}

// 以窗口隔离并行任务。注册在同步命令返回前完成，避免用户点关闭早于异步注册。
type Request = (String, String);
static ACTIVE: Mutex<BTreeMap<Request, AbortHandle>> = Mutex::new(BTreeMap::new());

struct Pending(Request);
impl Pending {
    fn register(window: &str, request: String) -> Result<(Self, AbortRegistration), String> {
        let key = (window.to_owned(), request);
        let mut active = ACTIVE.lock().unwrap();
        if active.contains_key(&key) {
            return Err("此任务仍在处理中。".into());
        }
        let (handle, registration) = AbortHandle::new_pair();
        active.insert(key.clone(), handle);
        Ok((Self(key), registration))
    }
}
impl Drop for Pending {
    fn drop(&mut self) {
        ACTIVE.lock().unwrap().remove(&self.0);
    }
}
pub(crate) fn cancel(window: &str, request: Option<&str>) {
    let handles: Vec<_> = ACTIVE
        .lock()
        .unwrap()
        .iter()
        .filter(|((label, id), _)| label == window && request.map_or(true, |v| v == id))
        .map(|(_, handle)| handle.clone())
        .collect();
    for handle in handles {
        handle.abort();
    }
}

#[tauri::command]
pub fn ai_cancel(window: WebviewWindow, request: String) {
    cancel(window.label(), Some(&request));
}

pub(crate) fn start(
    window: &str,
    request: String,
    provider: &settings::Provider,
    messages: Vec<Value>,
    channel: Channel<AiEvent>,
    output_limit: Option<u32>,
) -> Result<(), String> {
    if provider.api_key.trim().is_empty() {
        return Err("未设置密钥，请在 AI 设置中填写。".into());
    }
    if provider.model.trim().is_empty() {
        return Err("请在 AI 设置中选择模型。".into());
    }
    let (pending, reg) = Pending::register(window, request)?;
    let provider = provider.clone();
    tauri::async_runtime::spawn(async move {
        let result = Abortable::new(stream_chat(&provider, messages, &channel, output_limit), reg).await;
        drop(pending);
        let message = match result {
            Ok(Ok(())) => return,
            Ok(Err(e)) => e,
            Err(_) => "已停止生成".into(),
        };
        let _ = channel.send(AiEvent::Error { message });
    });
    Ok(())
}

/// 思考模式参数的厂商注册表：OpenAI 格式下各厂商的思考开关参数并不相同，
/// 且 OpenAI 等严格端点对未知参数直接报 400——因此按 baseUrl 匹配已知厂商
/// 才注入，未知厂商一律返回 None（不传参 = 厂商默认行为，绝不破坏可用性）。
/// 新厂商支持 = 在此函数加一个分支。开关参数的三种流派（均在 OpenAI 格式内）：
/// - `thinking.type`：DeepSeek / 智谱 / 豆包（火山方舟，含 auto 档）
/// - `enable_thinking`：通义百炼 / 硅基流动（仅流式调用可关——本管道恒流式 ✓；
///   纯思考模型如 QwQ/QVQ 不收此参数）
/// - `reasoning_effort`：OpenAI / xAI（只能调思考深浅，没有关闭档）
/// 另 OpenRouter 聚合层用 `reasoning.effort` 归一化。
///
/// 「关闭」的行为按厂商区分（这是按厂商匹配而非无脑发参的核心原因）：
/// 参数支持显式关闭且关闭有收益的（DeepSeek、豆包——推理模型默认开思考）
/// OFF 时注入 disabled；只能调深浅或对不支持模型会报错的（OpenAI/xAI/
/// 通义/硅基流动/智谱——GLM-5.3 系强制思考、不支持 disabled）OFF 不发参。
///
/// 厂商注册表只到「厂商」粒度；**同厂商不同模型**的支持差异（GLM-5.3 拒收
/// disabled、gpt-4o 拒收 reasoning_effort、QwQ 不收 enable_thinking…）由
/// should_retry_without_thinking 的自动降级兜底：参数被拒就去掉重试一次，
/// 不维护易碎的模型名单。
/// 同厂商不同模型的支持差异由 should_retry_without_thinking 的自动降级兜底；
/// 智谱 GLM-5.3 系的强制思考例外按模型名识别（见函数内注释）。
///
/// 强度统一压在 low 档：划词场景延迟敏感，本产品不需要重度思考——
/// 「关」能关的（DeepSeek/豆包/智谱非 5.3）显式关闭，「关不掉」的
/// （智谱 5.3、OpenAI 推理系）压到最轻档。
fn thinking_patch(base_url: &str, model: &str, on: bool) -> Option<Value> {
    let host = base_url.to_ascii_lowercase();
    let model_l = model.to_ascii_lowercase();
    if host.contains("xiaomimimo.com") {
        // 小米 MiMo：thinking{type}（官方默认 enabled）；文档无 reasoning_effort
        // 强度参数，不发（核实来源：mimo.mi.com 官方 OpenAI 兼容接口文档）
        return Some(if on {
            json!({ "thinking": { "type": "enabled" } })
        } else {
            json!({ "thinking": { "type": "disabled" } })
        });
    }
    if host.contains("api.deepseek.com") || host.contains("volces.com") {
        // DeepSeek / 豆包：开/关都注入（推理模型默认开思考，关闭须显式）
        return Some(if on {
            json!({ "thinking": { "type": "enabled" }, "reasoning_effort": "low" })
        } else {
            json!({ "thinking": { "type": "disabled" } })
        });
    }
    if host.contains("bigmodel.cn") {
        // 智谱：GLM-5.3 系强制思考且拒收 disabled，默认 effort 还是 high——
        // 无论开关都压到 low 档轻思考；其余型号（5.2-）支持 disabled：
        // 开 = enabled（自动判断深度），关 = disabled
        if model_l.contains("5.3") {
            return Some(
                json!({ "thinking": { "type": "enabled" }, "reasoning_effort": "low" }),
            );
        }
        return Some(if on {
            json!({ "thinking": { "type": "enabled" } })
        } else {
            json!({ "thinking": { "type": "disabled" } })
        });
    }
    if host.contains("dashscope.aliyuncs.com")
        || host.contains("siliconflow.cn")
        || host.contains("siliconflow.com")
    {
        // 通义百炼 / 硅基流动：enable_thinking 仅流式可关（本管道恒流式），
        // 纯思考模型不收此参数 → 仅开启时注入
        return on.then(|| json!({ "enable_thinking": true }));
    }
    if host.contains("api.openai.com") || host.contains("api.x.ai") {
        // OpenAI / xAI：ON = low 档轻思考。OFF：推理系模型（o1/o3/o4/gpt-5）
        // 没有关闭档 → 压到 low；非推理模型（gpt-4o 等）不收此参数 → 不传
        if on {
            return Some(json!({ "reasoning_effort": "low" }));
        }
        let reasoning_model = model_l.starts_with("o1")
            || model_l.starts_with("o3")
            || model_l.starts_with("o4")
            || model_l.starts_with("gpt-5");
        return reasoning_model.then(|| json!({ "reasoning_effort": "low" }));
    }
    if host.contains("openrouter.ai") {
        // OpenRouter 聚合层：reasoning.effort 归一化参数，不支持的模型自动忽略
        return on.then(|| json!({ "reasoning": { "effort": "low" } }));
    }
    None
}

/// 思考参数被拒时的自动降级判定：仅参数类 4xx（400/404/415/422）且确实注入过
/// 才值得重试；401/429 等与参数无关的状态重试也不会成功，不浪费请求
fn should_retry_without_thinking(status: u16, injected: bool) -> bool {
    injected && matches!(status, 400 | 404 | 415 | 422)
}

/// Responses 形态的思考参数（按厂商分派，范式同 thinking_patch）：
/// 各家对 effort 的语义/默认值不同，关思考在部分厂商必须显式传参——
/// 核实来源（2026-10 官方文档）：智谱 Response API（effort 默认 max，
/// none/minimal 才放弃思考，low/medium 映射 high）；百炼（reasoning.effort
/// 优先级高于 enable_thinking）；方舟（thinking 迁移为 reasoning）
fn responses_thinking_patch(base_url: &str, on: bool) -> Option<Value> {
    let host = base_url.to_ascii_lowercase();
    if host.contains("bigmodel.cn") {
        // 智谱：不开就会落到默认 max 重思考，关必须显式 minimal；开无轻档
        // （low 被映射为 high），只能以 low 表达「开」
        return Some(if on {
            json!({ "reasoning": { "effort": "low" } })
        } else {
            json!({ "reasoning": { "effort": "minimal" } })
        });
    }
    if host.contains("dashscope.aliyuncs.com") {
        // 百炼：reasoning.effort 优先级高于 enable_thinking；开 = low 档，
        // 关 = 显式关掉 enable_thinking（不发参会落回模型默认思考）
        return Some(if on {
            json!({ "reasoning": { "effort": "low" } })
        } else {
            json!({ "enable_thinking": false })
        });
    }
    // OpenAI 官方 / 方舟 / 其他兼容网关：开 = low 档轻思考；关 = 不发参
    // （等价模型默认；非推理模型拒收时由参数类 4xx 自动降级兜底）
    on.then(|| json!({ "reasoning": { "effort": "low" } }))
}

/// 多模态 content 统一压平：字符串 → (text, 无图)；数组 → text parts 归并
/// （多片以换行连接）、image_url 提取地址（chat 的对象形态 {image_url:{url}}
/// 与 Responses 的字符串形态都认）。system 等纯文本槽位只消费 text 部分
fn flatten_content(content: Option<&Value>) -> (String, Vec<String>) {
    let mut text = String::new();
    let mut images = Vec::new();
    match content {
        Some(Value::String(s)) => text.push_str(s),
        Some(Value::Array(parts)) => {
            for p in parts {
                match p.get("type").and_then(Value::as_str) {
                    Some("text") => {
                        if let Some(t) = p.get("text").and_then(Value::as_str) {
                            if !text.is_empty() {
                                text.push('\n');
                            }
                            text.push_str(t);
                        }
                    }
                    Some("image_url") => {
                        let url = p
                            .pointer("/image_url/url")
                            .and_then(Value::as_str)
                            .or_else(|| p.get("image_url").and_then(Value::as_str));
                        if let Some(u) = url {
                            images.push(u.to_string());
                        }
                    }
                    _ => {}
                }
            }
        }
        _ => {}
    }
    (text, images)
}

/// Chat Completions messages → Responses 请求体：system/developer 归入顶层
/// `instructions`（只归并文本 parts），其余按 role 平移进 `input`。带图消息
/// 的 content 用数组形态（input_text + input_image），纯文本消息保持字符串
/// content（与旧请求体逐字节兼容）
fn responses_body(model: &str, messages: &[Value]) -> Value {
    let mut instructions = String::new();
    let mut input: Vec<Value> = Vec::new();
    for m in messages {
        let role = m.get("role").and_then(Value::as_str).unwrap_or("user");
        let (text, images) = flatten_content(m.get("content"));
        if role == "system" || role == "developer" {
            if !instructions.is_empty() {
                instructions.push_str("\n\n");
            }
            instructions.push_str(&text);
        } else if images.is_empty() {
            input.push(json!({ "role": role, "content": text }));
        } else {
            let mut parts = vec![];
            if !text.is_empty() {
                parts.push(json!({ "type": "input_text", "text": text }));
            }
            for url in images {
                parts.push(json!({ "type": "input_image", "image_url": url }));
            }
            input.push(json!({ "role": role, "content": parts }));
        }
    }
    json!({ "model": model, "instructions": instructions, "input": input, "stream": true })
}

// 先按字节拆事件行，完整 data 交给 JSON 解码。网络分片可以落在 UTF-8 字符、
// CRLF、字段名里的任意位置。注释心跳和 event/id/retry 不是正文。
#[derive(Default)]
struct EventLines {
    line: Vec<u8>,
    data: Vec<u8>,
    after_cr: bool,
    started: bool,
}

impl EventLines {
    fn push(&mut self, byte: u8) -> Result<Option<Vec<u8>>, String> {
        let after_cr = std::mem::replace(&mut self.after_cr, byte == b'\r');
        if byte == b'\n' && after_cr {
            return Ok(None);
        }
        if !matches!(byte, b'\r' | b'\n') {
            if self.line.len() + self.data.len() >= 8 * 1024 * 1024 {
                return Err("模型返回的单条消息太长，请缩短输入。".into());
            }
            self.line.push(byte);
            return Ok(None);
        }
        let line = if std::mem::replace(&mut self.started, true) {
            &self.line[..]
        } else {
            self.line
                .strip_prefix(b"\xef\xbb\xbf")
                .unwrap_or(&self.line)
        };
        if line.is_empty() && !self.data.is_empty() {
            self.line.clear();
            return Ok(Some(std::mem::take(&mut self.data)));
        }
        if let Some(value) = line.strip_prefix(b"data:") {
            if !self.data.is_empty() {
                self.data.push(b'\n');
            }
            self.data
                .extend_from_slice(value.strip_prefix(b" ").unwrap_or(value));
        }
        self.line.clear();
        Ok(None)
    }
}

// 只传状态，不转发供应商的思考内容、原始报错和可能含凭据的请求地址。
#[derive(Default)]
struct Reply {
    has_output: bool,
    thinking: bool,
    finished: bool,
}

impl Reply {
    fn done(&self) -> Result<Option<AiEvent>, String> {
        if self.has_output {
            Ok(Some(AiEvent::Done))
        } else {
            Err("模型未返回正文，请检查模型设置。".into())
        }
    }

    fn event(&mut self, bytes: &[u8], responses: bool) -> Result<Option<AiEvent>, String> {
        let data = std::str::from_utf8(bytes)
            .map_err(|_| "模型响应的文字编码有误。")?
            .trim();
        if data.is_empty() {
            return Ok(None);
        }
        if data == "[DONE]" {
            return self.done();
        }
        let v: Value =
            serde_json::from_str(data).map_err(|_| "模型响应格式错误，请检查模型设置。")?;
        let kind = v["type"].as_str().unwrap_or("");
        if !v["error"].is_null() || matches!(kind, "error" | "response.error" | "response.failed") {
            let code = v
                .pointer("/error/code")
                .or_else(|| v.pointer("/response/error/code"))
                .or_else(|| v.get("code"))
                .and_then(Value::as_str);
            return Err(match code {
                Some("invalid_api_key") => http_error(401),
                Some("rate_limit_exceeded" | "insufficient_quota") => http_error(429),
                Some("context_length_exceeded") => "输入过长，请减少资料或缩短原文。".into(),
                _ => t("err.modelError").into(),
            });
        }
        let (content, thinking) = if responses {
            match kind {
                "response.completed" => return self.done(),
                "response.incomplete" => return Err("模型回答不完整，请缩短输入后重试。".into()),
                "response.refusal.delta" => return Err("模型拒绝回答，请调整输入。".into()),
                "response.output_text.delta" => (v["delta"].as_str(), false),
                k if k.starts_with("response.reasoning") => (None, true),
                _ => return Ok(None),
            }
        } else {
            let choice = &v["choices"][0];
            let delta = &choice["delta"];
            match choice["finish_reason"].as_str() {
                Some("stop") => self.finished = true,
                Some("length") => return Err("模型回答超出长度限制，请缩短输入。".into()),
                Some("content_filter") => return Err("回答被模型服务拦截，请调整输入。".into()),
                _ => {}
            }
            (
                delta["content"].as_str(),
                ["reasoning_content", "reasoning"]
                    .iter()
                    .any(|key| delta[*key].as_str().is_some_and(|s| !s.is_empty())),
            )
        };
        if let Some(text) = content.filter(|s| !s.is_empty()) {
            self.has_output = true;
            return Ok(Some(AiEvent::Delta {
                content: text.to_owned(),
            }));
        }
        if thinking && !self.thinking && !self.has_output {
            self.thinking = true;
            return Ok(Some(AiEvent::Thinking));
        }
        Ok(None)
    }
}

fn http_error(status: u16) -> String {
    let reason = match status {
        401 => "密钥无效，请在 AI 设置中检查。",
        403 => "没有使用权限，请检查模型和账号权限。",
        404 => "未找到模型或服务，请检查 AI 设置。",
        408 | 504 => "等待模型响应超时。",
        429 => "请求过于频繁或额度不足，请稍后再试或检查余额。",
        500..=599 => "模型服务暂时不可用，请稍后再试。",
        _ => "请求未被接受，请检查模型设置和输入内容。",
    };
    format!("HTTP {status}：{reason}")
}

fn network_error(e: reqwest::Error) -> String {
    if e.is_timeout() {
        "等待模型响应超时，请检查网络或稍后重试。".into()
    } else if e.is_body() || e.is_decode() {
        "模型响应中断，请检查网络。".into()
    } else {
        "无法连接模型服务，请检查网络和 AI 设置。".into()
    }
}

#[tauri::command]
pub fn ai_chat(
    app: AppHandle,
    window: WebviewWindow,
    messages: Vec<Value>,
    provider_id: Option<String>,
    task: Option<String>,
    request: Option<String>,
    channel: Channel<AiEvent>,
) -> Result<(), String> {
    let s = settings::current(&app);
    let provider = pick_provider(&s, provider_id.as_deref(), task.as_deref())?
        .ok_or_else(|| t("err.noModelService").to_string())?;
    start(
        window.label(),
        request.unwrap_or_else(|| uuid::Uuid::new_v4().to_string()),
        provider,
        messages,
        channel,
        None,
    )
}

async fn stream_chat(
    provider: &settings::Provider,
    messages: Vec<Value>,
    channel: &Channel<AiEvent>,
    output_limit: Option<u32>,
) -> Result<(), String> {
    let form_responses = provider.form == "responses";
    let base = provider.base_url.trim_end_matches('/');
    let url = if form_responses {
        format!("{base}/responses")
    } else {
        format!("{base}/chat/completions")
    };
    let mut body = if form_responses {
        responses_body(&provider.model, &messages)
    } else {
        json!({ "model": provider.model, "messages": messages, "stream": true })
    };
    if let Some(limit) = output_limit {
        let key = if form_responses { "max_output_tokens" }
            else if reqwest::Url::parse(base).ok().and_then(|u| u.host_str().map(str::to_owned)).as_deref() == Some("api.openai.com") {
                "max_completion_tokens"
            } else { "max_tokens" };
        body[key] = json!(limit);
    }
    // 识别思考阶段，仅报告状态。
    let patch = if form_responses {
        responses_thinking_patch(&provider.base_url, provider.thinking)
    } else {
        thinking_patch(&provider.base_url, &provider.model, provider.thinking)
    };
    if let Some(p) = &patch {
        if let (Some(obj), Some(po)) = (body.as_object_mut(), p.as_object()) {
            obj.extend(po.clone());
        }
    }

    let client = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(15))
        .timeout(Duration::from_secs(200))
        .read_timeout(Duration::from_secs(90))
        .build()
        .map_err(network_error)?;

    let mut resp = client
        .post(&url)
        .bearer_auth(provider.api_key.trim())
        .json(&body)
        .send()
        .await
        .map_err(network_error)?;

    // 同厂商的不同模型对思考参数的支持并不一致（GLM-5.3 拒收 disabled、
    // gpt-4o 拒收 reasoning_effort、QwQ 不收 enable_thinking…）——参数类
    // 4xx 时去掉思考参数重试一次，靠降级自愈而不是维护易碎的模型名单
    if !resp.status().is_success()
        && should_retry_without_thinking(resp.status().as_u16(), patch.is_some())
    {
        eprintln!(
            "[ai] HTTP {}：思考参数被模型拒绝，去除后自动重试",
            resp.status()
        );
        let mut plain = body.clone();
        if let (Some(obj), Some(po)) = (
            plain.as_object_mut(),
            patch.as_ref().and_then(|p| p.as_object()),
        ) {
            for k in po.keys() {
                obj.remove(k);
            }
        }
        resp = client
            .post(&url)
            .bearer_auth(provider.api_key.trim())
            .json(&plain)
            .send()
            .await
            .map_err(network_error)?;
    }

    if !resp.status().is_success() {
        return Err(http_error(resp.status().as_u16()));
    }

    let mut stream = resp.bytes_stream();
    let mut lines = EventLines::default();
    let mut reply = Reply::default();
    loop {
        // 部分网关在结束标记后直接关闭连接。只补齐分隔符，不能凭空补成功事件。
        let item = stream.next().await.transpose().map_err(network_error)?;
        for &byte in item.as_deref().unwrap_or(b"\n\n") {
            if let Some(data) = lines.push(byte)? {
                if let Some(event) = reply.event(&data, form_responses)? {
                    let done = matches!(event, AiEvent::Done);
                    channel.send(event).map_err(|_| "已停止生成")?;
                    if done {
                        return Ok(());
                    }
                }
                // 少数兼容服务只发送 finish_reason: stop，不再发送 [DONE]。
                if reply.finished {
                    reply.done()?;
                    let _ = channel.send(AiEvent::Done);
                    return Ok(());
                }
            }
        }
        if item.is_none() {
            break;
        }
    }
    // 异常断流不能被当作成功，否则截断的回答会进入缓存或写入笔记。
    Err("模型响应中断，未收到完整回答。".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn choosing_task_service_is_explicit_and_never_redirects_on_deletion() {
        let mut s = settings::Settings::default();
        s.providers = vec![
            settings::Provider::default(),
            settings::Provider {
                id: "other".into(),
                ..Default::default()
            },
        ];
        s.default_provider_id = "p1".into();
        s.ai_task_providers
            .insert("floating".into(), "other".into());
        assert_eq!(
            pick_provider(&s, None, Some("floating"))
                .unwrap()
                .unwrap()
                .id,
            "other"
        );
        assert_eq!(
            pick_provider(&s, None, Some("polish")).unwrap().unwrap().id,
            "p1"
        );
        assert_eq!(
            pick_provider(&s, Some("p1"), Some("floating"))
                .unwrap()
                .unwrap()
                .id,
            "p1"
        );
        s.providers.pop();
        assert!(pick_provider(&s, None, Some("floating")).is_err());
    }

    #[test]
    fn cancelling_one_request_does_not_interrupt_others() {
        let (background, first) = Pending::register("library-test", "batch".into()).unwrap();
        let (_manual, second) = Pending::register("library-test", "question".into()).unwrap();
        let (_floating, another) = Pending::register("floating-test", "batch".into()).unwrap();
        let first = Abortable::new(std::future::pending::<()>(), first);
        let second = Abortable::new(std::future::pending::<()>(), second);
        let another = Abortable::new(std::future::pending::<()>(), another);
        cancel("library-test", Some("batch"));
        assert!(first.is_aborted() && !second.is_aborted());
        assert!(Pending::register("library-test", "batch".into()).is_err());
        drop(background);
        let (_retry, retry) = Pending::register("library-test", "batch".into()).unwrap();
        let retry = Abortable::new(std::future::pending::<()>(), retry);
        cancel("library-test", None);
        assert!(retry.is_aborted() && second.is_aborted() && !another.is_aborted());
    }

    #[test]
    fn sse_multiline_mixed_newlines_and_chunked_utf8() {
        let input = concat!(
            "\u{feff}: heartbeat\r\n\r\n",
            "event: message\r\ndata: {\"choices\":[\r\ndata:{\"delta\":{\"content\":\"汉字🪶\"}}]}\n\r\n",
            "data: [DONE]\n\n"
        );
        let mut lines = EventLines::default();
        let mut reply = Reply::default();
        let events: Vec<_> = input
            .bytes()
            .filter_map(|byte| lines.push(byte).unwrap())
            .filter_map(|data| reply.event(&data, false).unwrap())
            .collect();
        assert!(
            matches!(events.as_slice(),[AiEvent::Delta { content }, AiEvent::Done] if content=="汉字🪶")
        );
    }

    #[test]
    fn sse_rejects_truncated_empty_or_invalid_replies_and_redacts_errors() {
        let mut reply = Reply::default();
        assert!(reply.event(b"[DONE]", false).is_err());
        assert!(reply.event(b"{", false).is_err());
        assert!(reply
            .event(br#"{"type":"response.incomplete"}"#, true)
            .is_err());
        assert!(reply
            .event(br#"{"choices":[{"finish_reason":"length"}]}"#, false)
            .is_err());
        assert!(
            reply
                .event(
                    br#"{"error":{"message":"secret","code":"invalid_api_key"}}"#,
                    false
                )
                .unwrap_err()
                == http_error(401)
        );
        let thinking = br#"{"type":"response.reasoning_summary_text.delta","delta":"hidden"}"#;
        assert!(matches!(
            reply.event(thinking, true),
            Ok(Some(AiEvent::Thinking))
        ));
        assert!(reply.event(thinking, true).unwrap().is_none());
        assert!(matches!(
            reply.event(
                br#"{"type":"response.output_text.delta","delta":"here"}"#,
                true
            ),
            Ok(Some(AiEvent::Delta { .. }))
        ));
        assert!(matches!(
            reply.event(br#"{"type":"response.completed"}"#, true),
            Ok(Some(AiEvent::Done))
        ));
    }

    #[test]
    fn real_stream_cancellation_drops_connection_after_first_chunk() {
        use std::{
            io::{BufRead, BufReader, Read, Write},
            net::TcpListener,
            sync::mpsc,
            thread,
        };
        let timeout = Duration::from_secs(6);
        let server = TcpListener::bind("127.0.0.1:0").unwrap();
        let provider = settings::Provider {
            base_url: format!("http://{}", server.local_addr().unwrap()),
            api_key: "test".into(),
            ..Default::default()
        };
        let (tx, rx) = mpsc::channel();
        let channel = Channel::new(move |body| {
            if let tauri::ipc::InvokeResponseBody::Json(text) = body {
                tx.send(serde_json::from_str::<Value>(&text).unwrap())
                    .unwrap();
            }
            Ok(())
        });
        let server_thread = thread::spawn(move || {
            let (mut socket, _) = server.accept().unwrap();
            socket.set_read_timeout(Some(timeout)).unwrap();
            let mut reader = BufReader::new(&socket);
            let mut len = 0;
            for header in reader.by_ref().lines() {
                let header = header.unwrap().to_lowercase();
                if header.is_empty() {
                    break;
                }
                if let Some(size) = header.strip_prefix("content-length:") {
                    len = size.trim().parse().unwrap();
                }
            }
            reader.read_exact(&mut vec![0; len]).unwrap();
            drop(reader);
            socket
                .write_all(
                    concat!(
                "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\n",
                "data:{\"choices\":[{\"delta\":{\"reasoning_content\":\"hidden\"}}]}\r\n\r\n",
                "data:{\"choices\":[{\"delta\":{\"content\":\"你好\"}}]}\r\n\r\n"
            )
                    .as_bytes(),
                )
                .unwrap();
            // 客户端必须在超时前主动中断连接。
            match socket.read(&mut [0; 1]) {
                Ok(0) => (),
                Err(e)
                    if matches!(
                        e.kind(),
                        std::io::ErrorKind::ConnectionReset | std::io::ErrorKind::ConnectionAborted
                    ) =>
                {
                    ()
                }
                result => panic!("connection is still open: {result:?}"),
            }
        });
        start("test-session", "req".into(), &provider, vec![], channel, None).unwrap();
        assert_eq!(
            rx.recv_timeout(timeout).unwrap(),
            json!({"type":"thinking"})
        );
        assert_eq!(
            rx.recv_timeout(timeout).unwrap(),
            json!({"type":"delta","content":"你好"})
        );
        cancel("test-session", Some("req"));
        let event = rx.recv_timeout(timeout).unwrap();
        assert_eq!(event["type"], "error");
        assert!(event["message"].as_str().unwrap().contains("停止"));
        server_thread.join().unwrap();
    }

    #[test]
    fn thinking_patch_known_vendors() {
        // DeepSeek / 豆包：开/关都注入（推理模型默认开思考，关闭须显式）；
        // 开启压在 low 档轻思考
        for url in [
            "https://api.deepseek.com",
            "https://api.deepseek.com/v1",
            "https://ark.cn-beijing.volces.com/api/v3",
        ] {
            let on = thinking_patch(url, "deepseek-chat", true).unwrap();
            assert_eq!(on.pointer("/thinking/type").unwrap(), "enabled");
            assert_eq!(on.get("reasoning_effort"), Some(&serde_json::json!("low")));
            let off = thinking_patch(url, "deepseek-chat", false).unwrap();
            assert_eq!(off.pointer("/thinking/type").unwrap(), "disabled");
        }
        // 智谱：5.3 系强制思考（拒收 disabled）→ 开关都压 low 档轻思考；
        // 5.2 及以下：开 = enabled，关 = disabled
        let on53 = thinking_patch(
            "https://open.bigmodel.cn/api/paas/v4",
            "glm-5.3-flash",
            true,
        )
        .unwrap();
        assert_eq!(on53.pointer("/thinking/type").unwrap(), "enabled");
        assert_eq!(on53.get("reasoning_effort"), Some(&serde_json::json!("low")));
        let off53 = thinking_patch(
            "https://open.bigmodel.cn/api/paas/v4",
            "glm-5.3-flash",
            false,
        )
        .unwrap();
        assert_eq!(off53.pointer("/thinking/type").unwrap(), "enabled");
        assert_eq!(
            off53.get("reasoning_effort"),
            Some(&serde_json::json!("low"))
        );
        let off52 = thinking_patch(
            "https://open.bigmodel.cn/api/paas/v4",
            "glm-5.2",
            false,
        )
        .unwrap();
        assert_eq!(off52.pointer("/thinking/type").unwrap(), "disabled");
        // 通义 / 硅基流动：仅开启注入（关闭不发参——纯思考模型不收此参数）
        for url in [
            "https://dashscope.aliyuncs.com/compatible-mode/v1",
            "https://api.siliconflow.cn/v1",
        ] {
            let on = thinking_patch(url, "qwen3-max", true).unwrap();
            assert_eq!(on.get("enable_thinking"), Some(&serde_json::json!(true)));
            assert!(thinking_patch(url, "qwen3-max", false).is_none());
        }
        // OpenAI / xAI：开启注入 low；关闭仅推理系模型（o1/o3/o4/gpt-5）压 low，
        // 非推理模型（gpt-4o）不发参
        for url in ["https://api.openai.com/v1", "https://api.x.ai/v1"] {
            let on = thinking_patch(url, "o3-mini", true).unwrap();
            assert_eq!(on.get("reasoning_effort"), Some(&serde_json::json!("low")));
            let off = thinking_patch(url, "o3-mini", false).unwrap();
            assert_eq!(off.get("reasoning_effort"), Some(&serde_json::json!("low")));
            assert!(thinking_patch(url, "gpt-4o", false).is_none());
        }
        // OpenRouter：reasoning.effort 归一化参数
        let on = thinking_patch("https://openrouter.ai/api/v1", "any-model", true).unwrap();
        assert_eq!(on.pointer("/reasoning/effort").unwrap(), "low");
        assert!(thinking_patch("https://openrouter.ai/api/v1", "any-model", false).is_none());
        // 小米 MiMo：thinking{type}（默认 enabled），无强度参数
        let on_mimo = thinking_patch("https://api.xiaomimimo.com/v1", "mimo-v2.6-flash", true).unwrap();
        assert_eq!(on_mimo.pointer("/thinking/type").unwrap(), "enabled");
        assert!(on_mimo.get("reasoning_effort").is_none());
        let off_mimo = thinking_patch("https://api.xiaomimimo.com/v1", "mimo-v2.6-flash", false).unwrap();
        assert_eq!(off_mimo.pointer("/thinking/type").unwrap(), "disabled");
    }

    #[test]
    fn responses_thinking_patch_vendors() {
        // 智谱：开 = low（服务端映射 high，无轻档）；关必须显式 minimal（默认 max）
        let on = responses_thinking_patch("https://open.bigmodel.cn/api/v1", true).unwrap();
        assert_eq!(on.pointer("/reasoning/effort").unwrap(), "low");
        let off = responses_thinking_patch("https://open.bigmodel.cn/api/v1", false).unwrap();
        assert_eq!(off.pointer("/reasoning/effort").unwrap(), "minimal");
        // 百炼：开 = low；关 = 显式 enable_thinking:false（不发参落回模型默认思考）
        let on = responses_thinking_patch(
            "https://dashscope.aliyuncs.com/compatible-mode/v1",
            true,
        )
        .unwrap();
        assert_eq!(on.pointer("/reasoning/effort").unwrap(), "low");
        let off = responses_thinking_patch(
            "https://dashscope.aliyuncs.com/compatible-mode/v1",
            false,
        )
        .unwrap();
        assert_eq!(off.get("enable_thinking"), Some(&serde_json::json!(false)));
        // OpenAI / 方舟 / 其他兼容网关：开 = low；关 = 不发参
        for url in ["https://api.openai.com/v1", "https://ark.cn-beijing.volces.com/api/v3"] {
            let on = responses_thinking_patch(url, true).unwrap();
            assert_eq!(on.pointer("/reasoning/effort").unwrap(), "low");
            assert!(responses_thinking_patch(url, false).is_none());
        }
    }

    #[test]
    fn thinking_patch_unknown_vendor_sends_nothing() {
        // 未知/自建网关不传参：严格端点对未知参数报 400，宁可不注入
        assert!(thinking_patch("https://my-proxy.example.com", "any", true).is_none());
        assert!(thinking_patch("https://my-proxy.example.com", "any", false).is_none());
    }

    #[test]
    fn responses_body_flattens_multimodal_content() {
        // 纯文本消息保持字符串 content（与旧请求体兼容）；带图消息转
        // input_text + input_image 数组；system 只归并文本 parts
        let messages = vec![
            json!({ "role": "system", "content": "你是译者" }),
            json!({ "role": "user", "content": "翻译图中文字" }),
            json!({ "role": "user", "content": [
                { "type": "text", "text": "提取图中全部文字" },
                { "type": "image_url", "image_url": { "url": "data:image/jpeg;base64,QUJD" } },
            ] }),
        ];
        let body = responses_body("vl-model", &messages);
        assert_eq!(body["instructions"], "你是译者");
        assert_eq!(body["input"][0]["content"], "翻译图中文字");
        assert_eq!(body["input"][1]["content"][0]["type"], "input_text");
        assert_eq!(body["input"][1]["content"][0]["text"], "提取图中全部文字");
        assert_eq!(body["input"][1]["content"][1]["type"], "input_image");
        assert_eq!(
            body["input"][1]["content"][1]["image_url"],
            "data:image/jpeg;base64,QUJD"
        );
        // 无图消息与多片文本归并：image_url 字符串形态（Responses 风格）也认
        let mixed = vec![json!({ "role": "user", "content": [
            { "type": "image_url", "image_url": "https://example.com/a.png" },
        ] })];
        let body2 = responses_body("vl-model", &mixed);
        assert_eq!(body2["input"][0]["content"][0]["type"], "input_image");
        assert_eq!(
            body2["input"][0]["content"][0]["image_url"],
            "https://example.com/a.png"
        );
    }

    #[test]
    fn thinking_patch_is_case_insensitive() {
        assert!(thinking_patch("https://API.DEEPSEEK.COM", "deepseek-chat", true).is_some());
        assert!(thinking_patch("https://Ark.CN-BEIJING.VOLCES.COM/api/v3", "doubao-seed-1.6", true)
            .is_some());
    }

    #[test]
    fn retry_only_for_param_rejections_with_injection() {
        // 参数类 4xx 且注入过 → 降级重试
        assert!(should_retry_without_thinking(400, true));
        assert!(should_retry_without_thinking(422, true));
        // 未注入过思考参数 → 没什么可去除，不重试
        assert!(!should_retry_without_thinking(400, false));
        // 401/429 与参数无关 → 重试也不会成功，不浪费请求
        assert!(!should_retry_without_thinking(401, true));
        assert!(!should_retry_without_thinking(429, true));
        // 5xx 是服务端问题，与参数无关
        assert!(!should_retry_without_thinking(500, true));
    }
}
