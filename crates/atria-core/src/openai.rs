//! OpenAI-compatible **Chat Completions** backend (`/v1/chat/completions`).
//!
//! Universal dialect spoken by OpenAI, Groq, DeepSeek, OpenRouter, Ollama —
//! and by **Google Gemini** through its OpenAI-compat layer:
//! `https://generativelanguage.googleapis.com/v1beta/openai/`
//!
//! The Atria gateway also exposes this dialect (with `reasoning_content` for
//! the reasoning traces of `Atria-Dawn-Preview`). Note: asking the Atria
//! router to *emit* tool calls on this endpoint is unreliable (can stall) —
//! agent mode on Atria keeps using the Messages API (`/v1/messages`) where
//! tool use is fully supported. Other providers emit `tool_calls` normally.

use crate::client::{ask_for_thinking, body_error, is_output_limit_stop_reason, new_call_id, post_adapting, ApiKind, ClientConfig, CoreError, StreamEvent, Turn};
use crate::sse::SseDecoder;
use crate::types::{Block, Message, Role, Usage};
use serde_json::{json, Value};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

/// HTTP client for `POST /v1/chat/completions`.
/// Normalize a user-entered base URL to the full Chat Completions endpoint.
/// Accepts bare hosts (`https://api.atria-asi.ai` → `/v1/chat/completions`),
/// versioned bases (`https://api.openai.com/v1`, Gemini's `/v1beta/openai`),
/// and full endpoints (kept as-is).
pub fn chat_completions_url(base: &str) -> String {
    let b = base.trim().trim_end_matches('/').to_string();
    if b.ends_with("/chat/completions") {
        return b;
    }
    let after_scheme = b.split_once("://").map(|(_, r)| r).unwrap_or(&b);
    if !after_scheme.contains('/') {
        // bare host — assume the standard /v1 prefix
        return format!("{b}/v1/chat/completions");
    }
    format!("{b}/chat/completions")
}

/// HTTP client for `POST /chat/completions`.
pub struct OpenAiClient {
    http: reqwest::Client,
}

impl Default for OpenAiClient {
    fn default() -> Self {
        Self::new()
    }
}

impl OpenAiClient {
    pub fn new() -> Self {
        // v0.29.0: shared client — honors the user-configured proxy
        Self {
            http: crate::client::chat_client(),
        }
    }

    pub async fn send(
        &self,
        cfg: &ClientConfig,
        messages: &[Message],
        tools: &[Value],
        mut on_event: impl FnMut(StreamEvent),
        stop: Arc<AtomicBool>,
    ) -> Result<Turn, CoreError> {
        let mut msgs: Vec<Value> = Vec::new();
        if !cfg.system.trim().is_empty() {
            msgs.push(json!({ "role": "system", "content": cfg.system }));
        }
        msgs.extend(to_openai_messages(messages));

        let mut body = json!({
            "model": cfg.model,
            "messages": msgs,
            "temperature": cfg.temperature,
            "max_tokens": cfg.max_tokens,
        });
        if cfg.tool_use_enabled && !tools.is_empty() {
            body["tools"] = Value::Array(tools.iter().map(to_openai_tool).collect());
            body["tool_choice"] = json!("auto");
        }
        // Chat Completions takes a word, not a budget: o-series and gpt-5 read
        // `reasoning_effort`, and one that does not know it is answered without it.
        ask_for_thinking(ApiKind::OpenAi, cfg, &mut body);
        if cfg.stream {
            body["stream"] = Value::Bool(true);
            body["stream_options"] = serde_json::json!({ "include_usage": true });
        }

        let url = chat_completions_url(&cfg.base_url);
        let resp = post_adapting(&url, &mut body, |body| {
            let req = self.http.post(&url).json(body);
            // Local servers (Ollama, LM Studio) run without a key.
            if cfg.api_key.trim().is_empty() { req } else { req.bearer_auth(cfg.api_key.trim()) }
        })
        .await?;

        if cfg.stream {
            self.read_stream(resp, &mut on_event, &stop).await
        } else {
            if stop.load(Ordering::Relaxed) {
                return Err(CoreError::Stopped);
            }
            let v: Value = resp.json().await?;
            turn_from_value(&v)
        }
    }

    async fn read_stream(
        &self,
        resp: reqwest::Response,
        on_event: &mut impl FnMut(StreamEvent),
        stop: &Arc<AtomicBool>,
    ) -> Result<Turn, CoreError> {
        use futures::StreamExt;

        let mut stream = SseDecoder::body(resp);
        let mut dec = SseDecoder::new();
        let mut thinking = String::new();
        let mut text = String::new();
        let mut calls: Vec<CallAcc> = Vec::new();
        let mut stop_reason = String::from("end_turn");
        let mut saw_finish_reason = false;
        let mut usage = Usage::default();

        while let Some(chunk) = stream.next().await {
            if stop.load(Ordering::Relaxed) {
                return Err(CoreError::Stopped);
            }
            let chunk = chunk?;

            for ev in dec.feed(&chunk) {
                let v = &ev.data;
                if let Some(error) = body_error(v) {
                    return Err(error);
                }
                // The token counts come in a last chunk of their own, which has
                // an empty `choices` list.
                if let Some(u) = v["usage"].as_object() {
                    if let Some(n) = u.get("prompt_tokens").or(u.get("input_tokens")).and_then(Value::as_u64) {
                        usage.input_tokens = n as u32;
                    }
                    if let Some(n) = u.get("completion_tokens").or(u.get("output_tokens")).and_then(Value::as_u64) {
                        usage.output_tokens = n as u32;
                    }
                }
                // `[DONE]` is a control marker recorded by the decoder, not a JSON event.
                let Some(choice) = v.pointer("/choices/0") else { continue };

                if let Some(fr) = choice["finish_reason"].as_str().filter(|fr| !fr.trim().is_empty()) {
                    stop_reason = map_finish(fr);
                    saw_finish_reason = true;
                }

                if let Some(delta) = choice.get("delta") {
                    // Reasoning models stream `reasoning_content` or `reasoning`;
                    // some gateways send the same words under both names.
                    let thought = ["reasoning_content", "reasoning"].into_iter().find_map(|key| delta[key].as_str().filter(|t| !t.is_empty()));
                    if let Some(t) = thought {
                        thinking.push_str(t);
                        on_event(StreamEvent::Thinking(t.to_string()));
                    }
                    if let Some(t) = delta["content"].as_str() {
                        if !t.is_empty() {
                            text.push_str(t);
                            on_event(StreamEvent::Text(t.to_string()));
                        }
                    }
                    for c in delta["tool_calls"].as_array().map(Vec::as_slice).unwrap_or(&[]) {
                        let at = call_slot(&mut calls, c);
                        let call = &mut calls[at];
                        if let Some(n) = c.pointer("/function/name").and_then(Value::as_str) {
                            if call.name != n {
                                call.name.push_str(n);
                            }
                        }
                        if !call.shown && !call.name.is_empty() {
                            call.shown = true;
                            on_event(StreamEvent::ToolStart { id: call.id.clone(), name: call.name.clone() });
                        }
                        if let Some(a) = c.pointer("/function/arguments").and_then(Value::as_str) {
                            call.args.push_str(a);
                            if !a.is_empty() {
                                on_event(StreamEvent::ToolArgs { id: call.id.clone(), n: a.len() });
                            }
                        }
                    }
                }
            }
        }

        if !saw_finish_reason && !dec.is_done() {
            return Err(CoreError::Api {
                status: 502,
                message: "stream ended before finish_reason or [DONE]; the partial answer was discarded".to_string(),
            });
        }

        let mut blocks: Vec<Block> = Vec::new();
        if !thinking.is_empty() {
            blocks.push(Block::Thinking { thinking, signature: None });
        }
        if !text.is_empty() {
            blocks.push(Block::Text { text });
        }
        for CallAcc { id, name, args, .. } in calls {
            let input = parse_tool_arguments(&args, &stop_reason)?;
            blocks.push(Block::ToolUse { id, name, input });
        }

        Ok(Turn {
            message: Message { role: Role::Assistant, content: blocks },
            stop_reason,
            usage,
        })
    }
}

/// One tool call while its pieces arrive.
struct CallAcc {
    index: u64,
    /// The id used from here on; made up when the server sent none in time.
    id: String,
    server_id: String,
    name: String,
    args: String,
    shown: bool,
}

/// The call a piece belongs to. Pieces share an `index`, but some servers send
/// every call with index 0 (or none). There a new id starts a new call, and so
/// does another name after complete arguments.
fn call_slot(calls: &mut Vec<CallAcc>, piece: &Value) -> usize {
    let index = piece["index"].as_u64().unwrap_or(0);
    let id = piece["id"].as_str().unwrap_or("");
    if let Some(at) = calls.iter().rposition(|c| c.index == index) {
        let call = &mut calls[at];
        let whole = |key: &str| piece["function"][key].as_str().is_some_and(|s| !s.is_empty());
        let next = if id.is_empty() {
            whole("name") && whole("arguments") && serde_json::from_str::<Value>(&call.args).is_ok()
        } else {
            !call.server_id.is_empty() && call.server_id != id
        };
        if !next {
            if call.server_id.is_empty() && !id.is_empty() {
                call.server_id = id.to_string();
                if !call.shown {
                    call.id = id.to_string();
                }
            }
            return at;
        }
    }
    calls.push(CallAcc {
        index,
        id: if id.is_empty() { new_call_id() } else { id.to_string() },
        server_id: id.to_string(),
        name: String::new(),
        args: String::new(),
        shown: false,
    });
    calls.len() - 1
}

fn map_finish(reason: &str) -> String {
    match reason.trim().to_ascii_lowercase().as_str() {
        "tool_calls" | "function_call" => "tool_use".to_string(),
        "length" | "max_tokens" | "max_output_tokens" | "token_limit" | "output_limit" => "max_tokens".to_string(),
        _ => reason.trim().to_string(),
    }
}

fn tool_arguments_error(output_limited: bool) -> CoreError {
    CoreError::Api {
        status: if output_limited { 422 } else { 502 },
        message: if output_limited {
            "model hit the output-token limit while finishing a tool call; raise the output limit and retry".to_string()
        } else {
            "provider returned incomplete or invalid tool-call JSON; the partial tool call was discarded".to_string()
        },
    }
}

fn parse_tool_arguments(args: &str, stop_reason: &str) -> Result<Value, CoreError> {
    let output_limited = is_output_limit_stop_reason(stop_reason);
    // A tool without parameters: servers send nothing, `""` or `null`.
    if !output_limited && matches!(args.trim(), "" | "null") {
        return Ok(json!({}));
    }
    let input = serde_json::from_str::<Value>(args).map_err(|_| tool_arguments_error(output_limited))?;
    if !input.is_object() {
        return Err(tool_arguments_error(output_limited));
    }
    Ok(input)
}

fn turn_from_value(v: &Value) -> Result<Turn, CoreError> {
    if let Some(error) = body_error(v) {
        return Err(error);
    }
    let msg = v.pointer("/choices/0/message").cloned().unwrap_or(Value::Null);
    let finish_reason = v.pointer("/choices/0/finish_reason")
        .and_then(Value::as_str)
        .filter(|reason| !reason.trim().is_empty())
        .ok_or_else(|| CoreError::Api {
            status: 502,
            message: "provider response omitted finish_reason; response may be incomplete".to_string(),
        })?;
    let stop_reason = map_finish(finish_reason);
    let mut blocks: Vec<Block> = Vec::new();

    for key in ["reasoning_content", "reasoning"] {
        if let Some(t) = msg[key].as_str() {
            if !t.is_empty() {
                blocks.push(Block::Thinking { thinking: t.to_string(), signature: None });
                break;
            }
        }
    }
    if let Some(t) = msg["content"].as_str() {
        if !t.is_empty() {
            blocks.push(Block::Text { text: t.to_string() });
        }
    }
    if let Some(calls) = msg["tool_calls"].as_array() {
        for c in calls {
            let output_limited = is_output_limit_stop_reason(&stop_reason);
            let args_value = c.pointer("/function/arguments");
            let input = match args_value {
                Some(Value::Object(object)) => Value::Object(object.clone()),
                Some(Value::String(args)) => parse_tool_arguments(args, &stop_reason)?,
                None | Some(Value::Null) if !output_limited => json!({}),
                _ => return Err(tool_arguments_error(output_limited)),
            };
            if !input.is_object() {
                return Err(tool_arguments_error(output_limited));
            }
            blocks.push(Block::ToolUse {
                id: c["id"].as_str().filter(|id| !id.is_empty()).map(str::to_string).unwrap_or_else(new_call_id),
                name: c.pointer("/function/name").and_then(Value::as_str).unwrap_or_default().to_string(),
                input,
            });
        }
    }

    Ok(Turn {
        message: Message { role: Role::Assistant, content: blocks },
        stop_reason,
        usage: Usage {
            input_tokens: v.pointer("/usage/prompt_tokens").and_then(Value::as_u64).unwrap_or(0) as u32,
            output_tokens: v
                .pointer("/usage/completion_tokens")
                .and_then(Value::as_u64)
                .unwrap_or(0) as u32,
        },
    })
}

/// Convert unified messages to the OpenAI `messages` array.
///
/// Thinking blocks are dropped (not representable in this dialect);
/// `tool_use`/`tool_result` map to `tool_calls` / `role:"tool"` messages.
pub fn to_openai_messages(messages: &[Message]) -> Vec<Value> {
    let mut out = Vec::new();

    for m in messages {
        match m.role {
            Role::User => {
                // 1) tool results as standalone `tool` messages …
                for b in &m.content {
                    if let Block::ToolResult { tool_use_id, content, is_error } = b {
                        let mut c = content.clone().unwrap_or_default();
                        if is_error == &Some(true) {
                            c = format!("[tool error] {c}");
                        }
                        out.push(json!({
                            "role": "tool",
                            "tool_call_id": tool_use_id,
                            "content": c,
                        }));
                    }
                }
                // 2) remaining text and images as a normal user message
                let text = join_texts(&m.content);
                let images: Vec<Value> = m
                    .content
                    .iter()
                    .filter_map(|b| match b {
                        Block::Image { data, media } => Some(json!({
                            "type": "image_url",
                            "image_url": { "url": format!("data:{media};base64,{data}") },
                        })),
                        _ => None,
                    })
                    .collect();
                if !images.is_empty() {
                    let mut parts = Vec::new();
                    if !text.is_empty() {
                        parts.push(json!({ "type": "text", "text": text }));
                    }
                    parts.extend(images);
                    out.push(json!({ "role": "user", "content": parts }));
                } else if !text.is_empty() {
                    out.push(json!({ "role": "user", "content": text }));
                }
            }
            Role::Assistant => {
                let text = join_texts(&m.content);
                let calls: Vec<Value> = m
                    .content
                    .iter()
                    .filter_map(|b| match b {
                        Block::ToolUse { id, name, input } => Some(json!({
                            "id": id,
                            "type": "function",
                            "function": {
                                "name": name,
                                "arguments": input.to_string(),
                            }
                        })),
                        _ => None,
                    })
                    .collect();

                let mut msg = json!({ "role": "assistant" });
                if calls.is_empty() {
                    msg["content"] = Value::String(text);
                } else {
                    msg["content"] =
                        if text.is_empty() { Value::Null } else { Value::String(text) };
                    msg["tool_calls"] = Value::Array(calls);
                }
                out.push(msg);
            }
        }
    }
    out
}

fn join_texts(blocks: &[Block]) -> String {
    blocks
        .iter()
        .filter_map(|b| match b {
            Block::Text { text } => Some(text.as_str()),
            _ => None,
        })
        .collect::<Vec<_>>()
        .join("\n")
}

/// Convert our Anthropic-style tool catalog to OpenAI function tools.
pub fn to_openai_tool(t: &Value) -> Value {
    json!({
        "type": "function",
        "function": {
            "name": t["name"],
            "description": t["description"],
            "parameters": t["input_schema"],
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn converts_messages_with_tools() {
        let msgs = vec![
            Message {
                role: Role::Assistant,
                content: vec![
                    Block::Thinking { thinking: "hmm".into(), signature: Some("s".into()) },
                    Block::ToolUse {
                        id: "call_1".into(),
                        name: "calculator".into(),
                        input: json!({ "expression": "2+2" }),
                    },
                ],
            },
            Message {
                role: Role::User,
                content: vec![
                    Block::ToolResult {
                        tool_use_id: "call_1".into(),
                        content: Some("2+2 = 4".into()),
                        is_error: Some(false),
                    },
                    Block::Text { text: "thanks".into() },
                ],
            },
        ];
        let out = to_openai_messages(&msgs);
        assert_eq!(out.len(), 3);
        assert_eq!(out[0]["tool_calls"][0]["function"]["name"], "calculator");
        assert!(out[0]["content"].is_null());
        assert_eq!(out[1]["role"], "tool");
        assert_eq!(out[1]["tool_call_id"], "call_1");
        assert_eq!(out[2]["role"], "user");
    }

    #[test]
    fn images_survive_every_shape_of_history() {
        let image = || Block::Image { data: "QQ==".into(), media: "image/png".into() };
        let result = |id: &str| Block::ToolResult { tool_use_id: id.into(), content: Some("r".into()), is_error: None };
        let out = to_openai_messages(&[
            Message { role: Role::User, content: vec![image(), Block::Text { text: "what is it?".into() }] },
            Message { role: Role::Assistant, content: vec![Block::Text { text: "a cat".into() }] },
            Message { role: Role::User, content: vec![result("a"), result("b")] },
            Message { role: Role::User, content: vec![image()] },
        ]);
        assert_eq!(out.len(), 5);
        assert_eq!(out[0]["content"][0]["text"], "what is it?");
        assert_eq!(out[0]["content"][1]["image_url"]["url"], "data:image/png;base64,QQ==");
        assert_eq!(out[4]["content"][0]["type"], "image_url");
    }

    #[test]
    fn parallel_calls_are_kept_apart() {
        let mut calls = Vec::new();
        // Pieces of one call share the index; the later ones have no id.
        assert_eq!(call_slot(&mut calls, &json!({ "index": 0, "id": "a" })), 0);
        assert_eq!(call_slot(&mut calls, &json!({ "index": 0 })), 0);
        assert_eq!(call_slot(&mut calls, &json!({ "index": 1, "id": "b" })), 1);
        assert_eq!(call_slot(&mut calls, &json!({ "index": 0 })), 0);
        // A server that numbers every call 0 still names them.
        assert_eq!(call_slot(&mut calls, &json!({ "id": "c" })), 2);
        // Calls without any id or number get an id of their own.
        let mut bare = Vec::new();
        let piece = json!({ "function": { "name": "web_search", "arguments": "{}" } });
        assert_eq!(call_slot(&mut bare, &piece), 0);
        bare[0].args = "{}".into();
        assert_eq!(call_slot(&mut bare, &piece), 1);
        assert!(!bare[0].id.is_empty() && bare[0].id != bare[1].id);
    }

    #[test]
    fn maps_tool_catalog() {
        let cat = crate::tools::tool_catalog();
        let f = to_openai_tool(&cat[0]);
        assert_eq!(f["type"], "function");
        assert_eq!(f["function"]["name"], "calculator");
    }

    #[test]
    fn maps_tool_calls_finish_reason() {
        assert_eq!(map_finish("tool_calls"), "tool_use");
        assert_eq!(map_finish("stop"), "stop");
        assert_eq!(map_finish("length"), "max_tokens");
        assert_eq!(map_finish("max_output_tokens"), "max_tokens");
    }

    #[test]
    fn non_stream_response_must_have_terminal_finish_reason() {
        let partial = json!({
            "choices": [{ "message": { "role": "assistant", "content": "partial" } }]
        });
        assert!(matches!(turn_from_value(&partial), Err(CoreError::Api { status: 502, .. })));
    }

    #[test]
    fn output_limited_tool_call_with_incomplete_arguments_is_rejected() {
        let partial = json!({
            "choices": [{
                "finish_reason": "length",
                "message": {
                    "role": "assistant",
                    "tool_calls": [{
                        "id": "call_1",
                        "function": { "name": "write_file", "arguments": "{\"path\":\"x\"" }
                    }]
                }
            }]
        });
        assert!(matches!(turn_from_value(&partial), Err(CoreError::Api { status: 422, .. })));
    }

    #[test]
    fn parses_tool_calls_response() {
        let v = json!({
            "choices": [{
                "index": 0,
                "finish_reason": "tool_calls",
                "message": {
                    "role": "assistant",
                    "content": null,
                    "reasoning_content": "let me think",
                    "tool_calls": [{
                        "id": "call_9",
                        "type": "function",
                        "function": { "name": "calculator", "arguments": "{\"expression\":\"17*24+3\"}" }
                    }]
                }
            }],
            "usage": { "prompt_tokens": 10, "completion_tokens": 20 }
        });
        let turn = turn_from_value(&v).unwrap();
        assert_eq!(turn.stop_reason, "tool_use");
        assert!(matches!(turn.message.content[0], Block::Thinking { .. }));
        match &turn.message.content[1] {
            Block::ToolUse { id, name, input } => {
                assert_eq!(id, "call_9");
                assert_eq!(name, "calculator");
                assert_eq!(input["expression"], "17*24+3");
            }
            other => panic!("expected tool_use, got {other:?}"),
        }
    }
}
