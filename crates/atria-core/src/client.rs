//! Anthropic-compatible **Messages API** client with SSE streaming.

use crate::sse::SseDecoder;
use crate::types::{Block, Message, Role, Usage};
use serde_json::{json, Value};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

/// Which wire protocol to speak.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum ApiKind {
    /// Anthropic Messages API (`/v1/messages`) — full agent tool use on Atria.
    #[default]
    Anthropic,
    /// OpenAI-compatible Chat Completions (`/v1/chat/completions`) —
    /// OpenAI, Gemini (compat layer), Groq, DeepSeek, OpenRouter, OmniRoute, ...
    OpenAi,
    /// chat.deepseek.com web API — signed-in `userToken`, no paid API key.
    DeepSeekWeb,
}

impl ApiKind {
    pub fn parse(s: &str) -> Self {
        match s.trim().to_ascii_lowercase().as_str() {
            "openai" | "oai" | "openai_compat" | "chat" | "chat_completions"
            | "chat-completions" | "completions" => ApiKind::OpenAi,
            "deepseek_web" | "deepseekweb" | "deepseek-web" | "ds_web" | "dsweb" => {
                ApiKind::DeepSeekWeb
            }
            _ => ApiKind::Anthropic,
        }
    }
}

/// How much of the allowance a model may spend on thinking before it answers.
/// The levels are a token budget, because that is what a provider charges for and
/// what it refuses: a gateway that does not know the word gets the request without
/// it (see [`drop_refused_setting`]) rather than an error the user cannot act on.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum Reasoning {
    #[default]
    Off,
    Low,
    Medium,
    High,
}

impl Reasoning {
    pub fn parse(raw: &str) -> Self {
        match raw.trim().to_ascii_lowercase().as_str() {
            "low" | "some" => Self::Low,
            "medium" | "med" | "mid" => Self::Medium,
            "high" | "max" | "think" => Self::High,
            _ => Self::Off,
        }
    }

    pub fn on(self) -> bool {
        !matches!(self, Self::Off)
    }

    /// The word the Chat Completions dialect takes.
    pub fn effort(self) -> Option<&'static str> {
        match self {
            Self::Low => Some("low"),
            Self::Medium => Some("medium"),
            Self::High => Some("high"),
            Self::Off => None,
        }
    }

    /// What to ask for, cut to fit the answer allowance: a provider refuses a
    /// `budget_tokens` that is not below `max_tokens`, and an answer that ends
    /// mid-sentence is worse than a shorter thought. None means there is no room.
    pub fn budget(self, max_tokens: u32) -> Option<u32> {
        let want = match self {
            Self::Low => 2_048,
            Self::Medium => 8_192,
            Self::High => 16_384,
            Self::Off => return None,
        };
        let fit = want.min(max_tokens.saturating_sub(1_024));
        (fit >= 1_024).then_some(fit)
    }
}

/// Connection + generation settings.
#[derive(Clone)]
pub struct ClientConfig {
    pub api_key: String,
    pub base_url: String,
    pub model: String,
    pub max_tokens: u32,
    pub temperature: f32,
    pub system: String,
    /// Use SSE streaming (`"stream": true`).
    pub stream: bool,
    /// Advertise built-in tools (calculator, time, memory).
    pub tools: bool,
    /// Derived per request: true if any enabled tool family is available.
    pub tool_use_enabled: bool,
    /// Which API dialect to use.
    pub kind: ApiKind,
    /// Local file-access tools (`list_files` / `read_file` / staged-or-automatic `write_file`).
    pub file_tools: bool,
    /// Default workspace for relative file-tool paths.
    pub workspace: String,
    /// Private app data directory for staged edits/backups.
    pub app_data: String,
    /// Provider-independent public web search/page tools.
    pub web_tools: bool,
    /// GitHub read and staged-write tools.
    pub github_tools: bool,
    /// GitHub token loaded natively from Windows Credential Manager (never sent to a model).
    pub github_token: String,
    /// Enables bounded autonomous actions: public browser launch and backed-up
    /// file writes only inside the configured workspace. GitHub writes remain approval-gated
    /// unless the separately opted-in full_access_mode is enabled.
    pub autonomous_mode: bool,
    /// Explicit high-risk trust mode: no per-action approval for currently supported tools.
    pub full_access_mode: bool,
    /// Allow automatic file writes relative to the current user's home
    /// folder instead of only the workspace.
    pub full_access_profile: bool,
    /// Full Access system file scope: file tools also accept absolute local
    /// paths (e.g. C:/Users/you/...) with the same guards; relative paths stay
    /// workspace-scoped.
    pub full_access_system: bool,
    /// Full Access bounded system tools: read-only system info and fixed
    /// Windows Settings pages (no shell, no explorer, no app launching).
    pub computer_tools: bool,
    /// Full Access terminal: run_command executes immediately when Full
    /// Access is on (explicit user opt-in); staged for approval otherwise.
    pub terminal_tools: bool,
    /// Optional active project folder. When non-empty it becomes the working
    /// base for file tools (relative paths), web downloads and terminal
    /// commands instead of the configured workspace.
    pub project_root: String,
    /// Codex (code) mode — the user's explicit coding section. It is a third
    /// trust tier between the ask-first default and Full Access:
    /// - terminal commands run immediately (like Full Access), always logged,
    ///   no admin escalation, working directory = active project or workspace;
    /// - file writes are applied automatically with backup inside the current
    ///   user's home folder (like the Full Access profile scope, never system).
    /// Web/GitHub/MCP/computer-tool gating stays exactly as configured.
    pub codex_mode: bool,
    /// How far Codex mode may go without the user (ignored elsewhere).
    pub code_access: crate::code::CodeAccess,
    /// Download root for the Full Access web-download tools; empty means the
    /// user's Desktop. The model may only address relative subfolders inside it.
    pub downloads_root: String,
    /// How much thinking the model is asked for, in the words of its dialect.
    pub reasoning: Reasoning,
    /// DeepSeek-web: the site's DeepThink toggle.
    pub web_thinking: bool,
    /// DeepSeek-web: the site's web-search toggle.
    pub web_search: bool,
    /// DeepSeek-web: reuse this chat session (keeps the site-side chat alive).
    pub web_session: String,
    /// DeepSeek-web: write-back channel for the session id actually used.
    pub web_session_out: Option<Arc<std::sync::Mutex<String>>>,
    /// MCP servers (stdio). Their tools are exposed to the model only while
    /// Full Access is on; every call is logged in the chat like other tools.
    pub mcp_servers: Vec<crate::mcp::McpServer>,
}

impl std::fmt::Debug for ClientConfig {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("ClientConfig")
            .field("api_key", &"<redacted>")
            .field("base_url", &self.base_url)
            .field("model", &self.model)
            .field("max_tokens", &self.max_tokens)
            .field("temperature", &self.temperature)
            .field("system", &"<omitted>")
            .field("stream", &self.stream)
            .field("tools", &self.tools)
            .field("tool_use_enabled", &self.tool_use_enabled)
            .field("kind", &self.kind)
            .field("file_tools", &self.file_tools)
            .field("workspace", &self.workspace)
            .field("app_data", &self.app_data)
            .field("web_tools", &self.web_tools)
            .field("github_tools", &self.github_tools)
            .field("github_token", &"<redacted>")
            .field("autonomous_mode", &self.autonomous_mode)
            .field("full_access_mode", &self.full_access_mode)
            .field("full_access_profile", &self.full_access_profile)
            .field("full_access_system", &self.full_access_system)
            .field("computer_tools", &self.computer_tools)
            .field("terminal_tools", &self.terminal_tools)
            .field("project_root", &self.project_root)
            .field("codex_mode", &self.codex_mode)
            .field("code_access", &self.code_access)
            .field("downloads_root", &self.downloads_root)
            .field("web_thinking", &self.web_thinking)
            .field("web_search", &self.web_search)
            .field("web_session", &"<omitted>")
            .finish()
    }
}

impl Default for ClientConfig {
    fn default() -> Self {
        Self {
            api_key: String::new(),
            base_url: "https://api.atria-asi.ai".to_string(),
            model: "Atria-Dawn-Preview".to_string(),
            max_tokens: 8192,
            temperature: 0.7,
            system: String::new(),
            stream: true,
            tools: true,
            tool_use_enabled: false,
            kind: ApiKind::Anthropic,
            file_tools: false,
            workspace: String::new(),
            app_data: String::new(),
            web_tools: false,
            github_tools: false,
            github_token: String::new(),
            autonomous_mode: false,
            full_access_mode: false,
            full_access_profile: true,
            full_access_system: false,
            computer_tools: true,
            terminal_tools: true,
            project_root: String::new(),
            codex_mode: false,
            code_access: Default::default(),
            downloads_root: String::new(),
            reasoning: Default::default(),
            web_thinking: true,
            web_search: false,
            web_session: String::new(),
            web_session_out: None,
            mcp_servers: Vec::new(),
        }
    }
}

/// Live events emitted while a turn is being generated.
#[derive(Debug, Clone)]
pub enum StreamEvent {
    Thinking(String),
    Text(String),
    ToolStart { id: String, name: String },
    /// Tool-call arguments are being generated (`n` = new argument chars).
    ToolArgs { id: String, n: usize },
}

/// One completed assistant turn.
#[derive(Debug, Clone)]
pub struct Turn {
    pub message: Message,
    pub stop_reason: String,
    pub usage: Usage,
}

/// Engine-level errors.
#[derive(Debug, thiserror::Error)]
pub enum CoreError {
    #[error("network error: {0}")]
    Http(#[from] reqwest::Error),
    #[error("api error ({status}): {message}")]
    Api { status: u16, message: String },
    #[error("stopped by user")]
    Stopped,
}

/// Provider stop reasons that mean the answer hit its configured output-token cap.
pub(crate) fn is_output_limit_stop_reason(reason: &str) -> bool {
    matches!(
        reason.trim().to_ascii_lowercase().as_str(),
        "max_tokens" | "length" | "max_output_tokens" | "token_limit" | "output_limit"
    )
}

/// v0.29.0: the user-configured HTTP proxy (Settings → اتصال) as a reqwest
/// proxy. `proxy::current()` is process-global — loaded from
/// `~/.atria/hf-proxy.json` at app startup and updated live by
/// `net_set_proxy` — and chat clients are built fresh per request, so the
/// setting always applies without a restart. Unparseable URLs are ignored
/// (a bad proxy must not break a working direct connection).
pub(crate) fn proxy_for_url(url: &str) -> Option<reqwest::Proxy> {
    // reqwest happily accepts any parseable URL (even ftp://), so gate the
    // schemes ourselves.
    let u = url.trim();
    if u.is_empty() || crate::proxy::validate(u).is_err() {
        return None;
    }
    // Names are looked up at the far end, as browsers do: on a filtered
    // network the local answer is often wrong.
    let u = &u.replacen("socks5://", "socks5h://", 1);
    // Servers on this computer or the home network (Ollama, LM Studio) are
    // never behind the proxy.
    let local = reqwest::NoProxy::from_string("localhost,127.0.0.0/8,::1,10.0.0.0/8,172.16.0.0/12,192.168.0.0/16,.local");
    reqwest::Proxy::all(u).ok().map(|proxy| proxy.no_proxy(local))
}

pub fn current_proxy() -> Option<reqwest::Proxy> {
    crate::proxy::current().and_then(|u| proxy_for_url(&u))
}

/// Shared reqwest client for all outbound chat traffic (Anthropic, OpenAI,
/// DeepSeek-Web, model catalog, file fetches). Honors the user proxy.
pub(crate) fn chat_client() -> reqwest::Client {
    let b = reqwest::Client::builder()
        .pool_idle_timeout(std::time::Duration::from_secs(30))
        .connect_timeout(std::time::Duration::from_secs(12))
        .read_timeout(std::time::Duration::from_secs(900));
    match current_proxy() {
        Some(p) => b.proxy(p).build().expect("build http client"),
        None => b.build().expect("build http client"),
    }
}

/// HTTP client for `POST /v1/messages`.
pub struct AtriaClient {
    http: reqwest::Client,
}

impl Default for AtriaClient {
    fn default() -> Self {
        Self::new()
    }
}

impl AtriaClient {
    pub fn new() -> Self {
        Self {
            http: chat_client(),
        }
    }

    /// Send `messages` to the model and return the full assistant turn.
    ///
    /// `on_event` receives live deltas (streaming) or nothing (non-streaming).
    /// `stop` aborts the stream mid-flight with [`CoreError::Stopped`].
    pub async fn send(
        &self,
        cfg: &ClientConfig,
        messages: &[Message],
        tools: &[Value],
        mut on_event: impl FnMut(StreamEvent),
        stop: Arc<AtomicBool>,
    ) -> Result<Turn, CoreError> {
        let mut body = json!({
            "model": cfg.model,
            "max_tokens": cfg.max_tokens,
            "temperature": cfg.temperature,
            "messages": to_anthropic_messages(messages),
        });
        if !cfg.system.trim().is_empty() {
            body["system"] = Value::String(cfg.system.clone());
        }
        if cfg.tool_use_enabled && !tools.is_empty() {
            body["tools"] = Value::Array(tools.to_vec());
            body["tool_choice"] = json!({ "type": "auto" });
        }
        if cfg.stream {
            body["stream"] = Value::Bool(true);
        }
        ask_for_thinking(ApiKind::Anthropic, cfg, &mut body);

        let url = messages_url(&cfg.base_url);
        let resp = post_adapting(&url, &mut body, |body| {
            self.http
                .post(&url)
                .header("x-api-key", &cfg.api_key)
                .header("anthropic-version", "2023-06-01")
                .json(body)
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
        let mut blocks: Vec<Acc> = Vec::new();
        let mut stop_reason = String::from("end_turn");
        let mut saw_stop_reason = false;
        let mut saw_message_stop = false;
        let mut usage = Usage::default();

        while let Some(chunk) = stream.next().await {
            if stop.load(Ordering::Relaxed) {
                return Err(CoreError::Stopped);
            }
            let chunk = chunk?;

            for ev in dec.feed(&chunk) {
                // Some gateways leave out the `event:` line; the payload names
                // its own type.
                let kind = if ev.name == "message" { ev.data["type"].as_str().unwrap_or("message") } else { ev.name.as_str() };
                match kind {
                    "message_start" => {
                        usage.input_tokens = ev
                            .data
                            .pointer("/message/usage/input_tokens")
                            .and_then(Value::as_u64)
                            .unwrap_or(0) as u32;
                    }
                    "content_block_start" => {
                        let cb = &ev.data["content_block"];
                        match cb["type"].as_str().unwrap_or("") {
                            "thinking" => blocks.push(Acc::Thinking {
                                text: cb["thinking"].as_str().unwrap_or("").to_string(),
                                signature: cb["signature"].as_str().map(str::to_string),
                            }),
                            "text" => {
                                blocks.push(Acc::Text(cb["text"].as_str().unwrap_or("").to_string()))
                            }
                            "tool_use" => {
                                let id = cb["id"].as_str().unwrap_or("").to_string();
                                let name = cb["name"].as_str().unwrap_or("").to_string();
                                on_event(StreamEvent::ToolStart { id: id.clone(), name: name.clone() });
                                // Anthropic opens tool blocks with `input: {}`; real
                                // arguments arrive in subsequent input_json_delta events.
                                blocks.push(Acc::ToolUse { id, name, input_json: String::new() });
                            }
                            _ => blocks.push(Acc::Skip),
                        }
                    }
                    "content_block_delta" => {
                        let idx = ev.data["index"].as_u64().unwrap_or(0) as usize;
                        let d = &ev.data["delta"];
                        match d["type"].as_str().unwrap_or("") {
                            "thinking_delta" => {
                                let t = d["thinking"].as_str().unwrap_or("");
                                open_block(&mut blocks, idx, || Acc::Thinking { text: String::new(), signature: None });
                                if let Some(Acc::Thinking { text, .. }) = blocks.get_mut(idx) {
                                    text.push_str(t);
                                }
                                if !t.is_empty() {
                                    on_event(StreamEvent::Thinking(t.to_string()));
                                }
                            }
                            "signature_delta" => {
                                if let Some(Acc::Thinking { signature, .. }) = blocks.get_mut(idx) {
                                    *signature = d["signature"].as_str().map(str::to_string);
                                }
                            }
                            "text_delta" => {
                                let t = d["text"].as_str().unwrap_or("");
                                open_block(&mut blocks, idx, || Acc::Text(String::new()));
                                if let Some(Acc::Text(text)) = blocks.get_mut(idx) {
                                    text.push_str(t);
                                }
                                if !t.is_empty() {
                                    on_event(StreamEvent::Text(t.to_string()));
                                }
                            }
                            "input_json_delta" => {
                                let p = d["partial_json"].as_str().unwrap_or("");
                                if let Some(Acc::ToolUse { input_json, .. }) = blocks.get_mut(idx) {
                                    input_json.push_str(p);
                                }
                                if !p.is_empty() {
                                    if let Some(Acc::ToolUse { id, .. }) = blocks.get(idx) {
                                        if !id.is_empty() {
                                            on_event(StreamEvent::ToolArgs {
                                                id: id.clone(),
                                                n: p.len(),
                                            });
                                        }
                                    }
                                }
                            }
                            _ => {}
                        }
                    }
                    "message_delta" => {
                        if let Some(sr) =
                            ev.data.pointer("/delta/stop_reason").and_then(Value::as_str)
                        {
                            stop_reason = sr.to_string();
                            saw_stop_reason = !sr.trim().is_empty();
                        }
                        if let Some(n) = ev.data.pointer("/usage/output_tokens").and_then(Value::as_u64) {
                            usage.output_tokens = n as u32;
                        }
                        // Gateways that count at the end send zero in `message_start`.
                        if let Some(n) = ev.data.pointer("/usage/input_tokens").and_then(Value::as_u64).filter(|n| *n > 0) {
                            usage.input_tokens = n as u32;
                        }
                    }
                    "message_stop" => saw_message_stop = true,
                    "error" => return Err(body_error(&ev.data).unwrap_or(CoreError::Api { status: 502, message: "stream error".into() })),
                    _ => {} // message_stop, ping, ...
                }
            }
        }

        if !saw_message_stop && !saw_stop_reason {
            return Err(CoreError::Api {
                status: 502,
                message: "stream ended before the provider sent a completion event; the partial answer was discarded".to_string(),
            });
        }
        let output_limited = is_output_limit_stop_reason(&stop_reason);
        let malformed_tool = blocks.iter().any(|block| match block {
            Acc::ToolUse { input_json, .. } if input_json.trim().is_empty() => output_limited,
            Acc::ToolUse { input_json, .. } => serde_json::from_str::<Value>(input_json)
                .map(|input| !input.is_object())
                .unwrap_or(true),
            _ => false,
        });
        if malformed_tool {
            return Err(CoreError::Api {
                status: if output_limited { 422 } else { 502 },
                message: if output_limited {
                    "model hit the output-token limit while finishing a tool call; raise the output limit and retry".to_string()
                } else {
                    "provider ended with incomplete or invalid tool-call JSON; the partial tool call was discarded".to_string()
                },
            });
        }

        Ok(Turn {
            message: Message { role: Role::Assistant, content: acc_to_blocks(blocks) },
            stop_reason,
            usage,
        })
    }
}

/// In-flight accumulator for one content block (streaming).
enum Acc {
    Thinking { text: String, signature: Option<String> },
    Text(String),
    ToolUse { id: String, name: String, input_json: String },
    Skip,
}

/// Some gateways send the text of a block without opening the block first. It
/// was on screen but missing from the finished answer.
fn open_block(blocks: &mut Vec<Acc>, index: usize, new: impl FnOnce() -> Acc) {
    if (blocks.len()..blocks.len() + 8).contains(&index) {
        blocks.resize_with(index, || Acc::Skip);
        blocks.push(new());
    }
}

fn acc_to_blocks(accs: Vec<Acc>) -> Vec<Block> {
    accs.into_iter()
        .filter_map(|a| match a {
            Acc::Thinking { text, signature } => Some(Block::Thinking { thinking: text, signature }),
            Acc::Text(text) => Some(Block::Text { text }),
            Acc::ToolUse { id, name, input_json } => {
                let input = if input_json.trim().is_empty() {
                    json!({})
                } else {
                    serde_json::from_str(&input_json).unwrap_or_else(|_| json!({}))
                };
                Some(Block::ToolUse { id, name, input })
            }
            Acc::Skip => None,
        })
        .collect()
}

/// Map internal messages to Anthropic wire format (images become `source` blocks).
fn to_anthropic_messages(messages: &[Message]) -> Vec<Value> {
    messages
        .iter()
        .filter_map(|m| {
            let content: Vec<Value> = m
                .content
                .iter()
                // The Messages API refuses a request with an empty text block,
                // but models do produce them right before a tool call.
                .filter(|b| !matches!(b, Block::Text { text } if text.trim().is_empty()))
                .map(|b| match b {
                    Block::Image { data, media } => json!({
                        "type": "image",
                        "source": { "type": "base64", "media_type": media, "data": data },
                    }),
                    other => serde_json::to_value(other).unwrap_or(Value::Null),
                })
                .collect();
            (!content.is_empty()).then(|| json!({ "role": m.role, "content": content }))
        })
        .collect()
}

fn turn_from_value(v: &Value) -> Result<Turn, CoreError> {
    if let Some(error) = body_error(v) {
        return Err(error);
    }
    let stop_reason = v["stop_reason"].as_str().filter(|reason| !reason.trim().is_empty()).ok_or_else(|| {
        CoreError::Api {
            status: 502,
            message: "provider response omitted stop_reason; response may be incomplete".to_string(),
        }
    })?.to_string();
    let content = Block::from_api_array(&v["content"]);
    let malformed_tool = content.iter().any(|block| {
        matches!(block, Block::ToolUse { input, .. } if !input.is_object())
    });
    if malformed_tool {
        let output_limited = is_output_limit_stop_reason(&stop_reason);
        return Err(CoreError::Api {
            status: if output_limited { 422 } else { 502 },
            message: if output_limited {
                "model hit the output-token limit while finishing a tool call; raise the output limit and retry".to_string()
            } else {
                "provider returned an invalid tool-call input; the partial tool call was discarded".to_string()
            },
        });
    }
    Ok(Turn {
        message: Message { role: Role::Assistant, content },
        stop_reason,
        usage: Usage {
            input_tokens: v.pointer("/usage/input_tokens").and_then(Value::as_u64).unwrap_or(0) as u32,
            output_tokens: v.pointer("/usage/output_tokens").and_then(Value::as_u64).unwrap_or(0) as u32,
        },
    })
}

/// Normalize a user-entered base URL to the full Messages endpoint.
/// Accepts `https://host`, `https://host/`, `https://host/v1`,
/// `https://host/v1/messages`, `https://host/messages` — all resolve to
/// `https://host/v1/messages`.
pub fn messages_url(base: &str) -> String {
    let mut b = base.trim().trim_end_matches('/').to_string();
    for suffix in ["/v1/messages", "/messages", "/v1"] {
        if b.ends_with(suffix) {
            b.truncate(b.len() - suffix.len());
            break;
        }
    }
    format!("{}/v1/messages", b.trim_end_matches('/'))
}

pub(crate) fn extract_error(text: &str) -> String {
    if let Ok(v) = serde_json::from_str::<Value>(text) {
        if let Some(m) = v.pointer("/error/message").and_then(Value::as_str) {
            return m.to_string();
        }
        for key in ["message", "error", "detail"] {
            if let Some(m) = v[key].as_str() {
                return m.to_string();
            }
        }
    }
    text.chars().take(400).collect()
}

/// The error inside a body that came with status 200, or inside a stream. Its
/// kind becomes the matching status, so a busy server is tried again.
pub(crate) fn body_error(v: &Value) -> Option<CoreError> {
    let error = v.get("error").filter(|e| match e {
        Value::Null | Value::Bool(false) => false,
        Value::String(text) => !text.is_empty(),
        _ => true,
    })?;
    let kind = error["type"].as_str().or_else(|| error["code"].as_str()).unwrap_or("");
    let code = error["code"].as_u64().or_else(|| error["code"].as_str()?.parse().ok()).filter(|n| (400..600).contains(n));
    let status = match code {
        Some(code) => code as u16,
        None if kind.contains("overloaded") => 529,
        None if kind.contains("rate_limit") => 429,
        None if kind.contains("timeout") => 504,
        None if matches!(kind, "api_error" | "server_error" | "internal_error" | "internal_server_error") => 500,
        None => 400,
    };
    let message = match error {
        Value::String(text) => text.clone(),
        other => extract_error(&other.to_string()),
    };
    Some(CoreError::Api { status, message })
}

/// Posts a chat request. When the server refuses one optional setting (newer
/// OpenAI models want `max_completion_tokens` and only their own temperature),
/// the request is sent again without it instead of failing the whole turn.
pub(crate) async fn post_adapting(
    url: &str,
    body: &mut Value,
    request: impl Fn(&Value) -> reqwest::RequestBuilder,
) -> Result<reqwest::Response, CoreError> {
    loop {
        let resp = request(&*body).send().await?;
        let status = resp.status().as_u16();
        if resp.status().is_success() {
            return Ok(resp);
        }
        let message = extract_error(&resp.text().await.unwrap_or_default());
        if matches!(status, 400 | 422) && drop_refused_setting(body, &message) {
            continue;
        }
        return Err(CoreError::Api { status, message: format!("{message} [{url}]") });
    }
}

/// Adds the thinking request, in the words of the dialect that receives it.
/// Returns what was asked for, or `None` when the body is left untouched —
/// either the user asked for no thinking, or the answer allowance is too small
/// for a thought to fit inside it.
pub(crate) fn ask_for_thinking(kind: ApiKind, cfg: &ClientConfig, body: &mut Value) -> Option<u32> {
    if !cfg.reasoning.on() {
        return None;
    }
    match kind {
        ApiKind::OpenAi => {
            let word = cfg.reasoning.effort()?;
            body["reasoning_effort"] = Value::String(word.to_string());
            Some(0)
        }
        _ => {
            let budget = cfg.reasoning.budget(cfg.max_tokens)?;
            body["thinking"] = json!({ "type": "enabled", "budget_tokens": budget });
            // While it thinks, Anthropic accepts only the default temperature; a saved
            // 0.2 would turn the whole request into a 400.
            body["temperature"] = json!(1.0);
            Some(budget)
        }
    }
}

/// Changes the one setting an error message complains about. False when there
/// is nothing left to change, so the caller always stops.
fn drop_refused_setting(body: &mut Value, message: &str) -> bool {
    let m = message.to_lowercase();
    let refused = ["unsupported", "not supported", "not support", "unknown", "unrecognized", "deprecated", "not permitted", "not allowed", "only the default", "invalid parameter", "extra inputs"]
        .iter()
        .any(|w| m.contains(w));
    let Some(map) = body.as_object_mut() else { return false };
    // Thinking is the newest of these words, and the parameter a mixed gateway is
    // most likely not to know. Losing the thought is better than losing the answer.
    if refused && (m.contains("thinking") || m.contains("reasoning")) {
        for key in ["thinking", "reasoning_effort", "reasoning"] {
            if map.remove(key).is_some() {
                return true;
            }
        }
    }
    if m.contains("max_completion_tokens") && !map.contains_key("max_completion_tokens") {
        if let Some(limit) = map.remove("max_tokens") {
            map.insert("max_completion_tokens".into(), limit);
            return true;
        }
    }
    refused && ["temperature", "stream_options"].iter().any(|key| m.contains(key) && map.remove(*key).is_some())
}

/// Id for a tool call that came without one. It is unique for the whole run:
/// providers refuse a history in which two calls share an id.
pub(crate) fn new_call_id() -> String {
    static NEXT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);
    format!("call_atria_{}", NEXT.fetch_add(1, Ordering::Relaxed))
}

/// Gives up on `work` as soon as the user stops the answer. Without this a
/// silent server would hold the answer until its next byte, or for minutes.
pub(crate) async fn until_stopped<T>(work: impl std::future::Future<Output = T>, stop: &AtomicBool) -> Result<T, CoreError> {
    tokio::select! {
        done = work => Ok(done),
        _ = async {
            while !stop.load(Ordering::Relaxed) {
                tokio::time::sleep(std::time::Duration::from_millis(80)).await;
            }
        } => Err(CoreError::Stopped),
    }
}

/// Unified send: routes to the Messages API or the Chat Completions backend,
/// chosen via [`ClientConfig::kind`]. This is what the agent loop calls.
pub async fn send(
    cfg: &ClientConfig,
    messages: &[Message],
    tools: &[Value],
    on_event: impl FnMut(StreamEvent),
    stop: Arc<AtomicBool>,
) -> Result<Turn, CoreError> {
    let flag = stop.clone();
    let turn = async move {
        match cfg.kind {
            ApiKind::Anthropic => {
                AtriaClient::new().send(cfg, messages, tools, on_event, stop).await
            }
            ApiKind::OpenAi => {
                crate::openai::OpenAiClient::new()
                    .send(cfg, messages, tools, on_event, stop)
                    .await
            }
            ApiKind::DeepSeekWeb => {
                crate::dsweb::DsWebClient::new()
                    .send(cfg, messages, tools, on_event, stop)
                    .await
            }
        }
    };
    until_stopped(turn, &flag).await?
}

/// Model catalog URL that belongs to a base URL. It sits next to the chat
/// endpoint, so any base that can chat also lists its models: `/v1/models` for
/// Anthropic and bare hosts, `{base}/models` for versioned bases such as
/// Gemini's `/v1beta/openai` or Z.AI's `/api/paas/v4`.
pub fn models_url(kind: ApiKind, base: &str) -> String {
    if kind == ApiKind::Anthropic {
        let url = messages_url(base);
        let root = url.trim_end_matches("/messages");
        // Anthropic pages its catalog by 20 unless asked for more.
        let query = if is_host(base, "api.anthropic.com") { "?limit=1000" } else { "" };
        return format!("{root}/models{query}");
    }
    let chat = crate::openai::chat_completions_url(base);
    let root = chat.trim_end_matches("/chat/completions");
    let after_scheme = root.split_once("://").map(|(_, r)| r).unwrap_or(root);
    if after_scheme.contains('/') { format!("{root}/models") } else { format!("{root}/v1/models") }
}

fn is_host(base: &str, host: &str) -> bool {
    let rest = base.trim().split_once("://").map(|(_, r)| r).unwrap_or(base.trim());
    rest.split(['/', ':', '?']).next().unwrap_or("").eq_ignore_ascii_case(host)
}

/// Model ids out of a catalog response: `{"data": [{"id": …}]}` (OpenAI,
/// Anthropic) or a bare array (Together). `None` means the
/// body is not a model catalog at all; an empty catalog is a valid answer.
fn parse_model_ids(text: &str) -> Option<Vec<String>> {
    let v: Value = serde_json::from_str(text).ok()?;
    let list: &[Value] = match &v {
        Value::Array(items) => items.as_slice(),
        Value::Object(map) => match map.get("data")? {
            Value::Array(items) => items.as_slice(),
            // Ollama answers `"data": null` when no model is installed.
            Value::Null => &[],
            _ => return None,
        },
        _ => return None,
    };
    let mut ids: Vec<String> = list
        .iter()
        .filter_map(|m| m.get("id").and_then(Value::as_str))
        // Gemini prefixes ids with its resource name.
        .map(|id| id.trim().trim_start_matches("models/").to_string())
        .filter(|id| !id.is_empty())
        .collect();
    ids.sort();
    ids.dedup();
    Some(ids)
}

/// Live model catalog of a provider, used by the model pickers.
pub async fn list_models(kind: ApiKind, base: &str, key: &str) -> Result<Vec<String>, CoreError> {
    let url = models_url(kind, base);
    let key = key.trim();
    let mut req = chat_client().get(&url).timeout(std::time::Duration::from_secs(20));
    if kind == ApiKind::Anthropic {
        req = req.header("anthropic-version", "2023-06-01");
        if !key.is_empty() {
            req = req.header("x-api-key", key);
        }
    }
    // Messages-API gateways may read either header; Anthropic itself treats a
    // bearer value as an OAuth token, so it only gets `x-api-key`.
    if !key.is_empty() && !(kind == ApiKind::Anthropic && is_host(base, "api.anthropic.com")) {
        req = req.header("Authorization", format!("Bearer {key}"));
    }
    let resp = req.send().await?;
    let status = resp.status().as_u16();
    let text = resp.text().await.unwrap_or_default();
    if status != 200 {
        return Err(CoreError::Api {
            status,
            message: format!("{} [{url}]", extract_error(&text)),
        });
    }
    parse_model_ids(&text).ok_or_else(|| CoreError::Api {
        status,
        message: format!("response is not a model list [{url}]"),
    })
}

/// Plain HTTP GET that returns the body bytes (the CLI self-updater uses
/// this to pull release assets; no provider auth involved).
pub async fn http_get_bytes(url: &str, timeout_secs: u64) -> Result<Vec<u8>, CoreError> {
    let client = chat_client();
    let resp = client.get(url).timeout(std::time::Duration::from_secs(timeout_secs.max(10))).send().await?;
    let status = resp.status().as_u16();
    let bytes = resp.bytes().await?;
    if !(200..300).contains(&status) {
        let snippet: String = String::from_utf8_lossy(&bytes).chars().take(200).collect();
        return Err(CoreError::Api { status, message: format!("{snippet} [{url}]") });
    }
    Ok(bytes.to_vec())
}

/// Remove thinking blocks from history (fallback when a gateway rejects them).
pub fn strip_thinking(messages: &mut [Message]) {
    for m in messages.iter_mut() {
        m.content.retain(|b| !matches!(b, Block::Thinking { .. }));
        if m.content.is_empty() {
            m.content.push(Block::Text { text: "(continue)".to_string() });
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn thinking_is_asked_in_the_words_of_the_dialect() {
        let mut cfg = ClientConfig { max_tokens: 8_192, reasoning: Reasoning::High, ..ClientConfig::default() };
        let mut body = json!({ "model": "m", "max_tokens": 8_192, "temperature": 0.2 });
        // off means the body is left exactly as it was
        let mut quiet = body.clone();
        assert_eq!(ask_for_thinking(ApiKind::Anthropic, &ClientConfig { reasoning: Reasoning::Off, ..cfg.clone() }, &mut quiet), None);
        assert_eq!(quiet, body);
        assert_eq!(ask_for_thinking(ApiKind::Anthropic, &cfg, &mut body), Some(7_168));
        assert_eq!(body["thinking"]["budget_tokens"], json!(7_168));
        assert_eq!(body["temperature"], json!(1.0), "thinking accepts no other temperature");
        let mut openai = json!({ "model": "m" });
        cfg.reasoning = Reasoning::Medium;
        ask_for_thinking(ApiKind::OpenAi, &cfg, &mut openai);
        assert_eq!(openai["reasoning_effort"], json!("medium"));
        assert!(openai.get("thinking").is_none(), "the word, not the budget");
        // an allowance too small for a thought asks for nothing rather than a broken request
        cfg.max_tokens = 1_536;
        let mut small = json!({});
        assert_eq!(ask_for_thinking(ApiKind::Anthropic, &cfg, &mut small), None);
        assert!(small.get("thinking").is_none());
    }

    #[test]
    fn a_gateway_that_does_not_know_thinking_still_gets_the_answer() {
        let mut body = json!({ "thinking": { "type": "enabled", "budget_tokens": 4_096 }, "temperature": 1.0 });
        assert!(drop_refused_setting(&mut body, "Invalid parameter: thinking is not supported for this model"));
        assert!(body.get("thinking").is_none(), "{body}");
        let mut effort = json!({ "reasoning_effort": "high", "temperature": 0.7 });
        assert!(drop_refused_setting(&mut effort, "Extra inputs are not permitted: reasoning_effort"));
        assert!(effort.get("reasoning_effort").is_none(), "{effort}");
        // a message that complains about something else changes nothing
        let mut other = json!({ "thinking": { "type": "enabled" } });
        assert!(!drop_refused_setting(&mut other, "Rate limit exceeded"));
        assert!(other.get("thinking").is_some());
    }

    #[test]
    fn levels_parse_and_scale() {
        assert_eq!(Reasoning::parse(""), Reasoning::Off);
        assert_eq!(Reasoning::parse("off"), Reasoning::Off);
        assert_eq!(Reasoning::parse(" High "), Reasoning::High);
        assert_eq!(Reasoning::parse("banana"), Reasoning::Off);
        assert_eq!(Reasoning::Low.budget(65_536), Some(2_048));
        assert_eq!(Reasoning::Medium.budget(65_536), Some(8_192));
        assert_eq!(Reasoning::High.budget(65_536), Some(16_384));
        assert_eq!(Reasoning::High.budget(3_000), Some(1_976));
        assert_eq!(Reasoning::Off.effort(), None);
        assert_eq!(Reasoning::Medium.effort(), Some("medium"));
        assert!(!Reasoning::Off.on() && Reasoning::Low.on());
    }

    #[test]
    fn a_refused_setting_is_dropped_once() {
        let mut body = json!({ "model": "m", "max_tokens": 10, "temperature": 0.7 });
        assert!(drop_refused_setting(
            &mut body,
            "Unsupported parameter: 'max_tokens' is not supported with this model. Use 'max_completion_tokens' instead."
        ));
        assert_eq!(body, json!({ "model": "m", "max_completion_tokens": 10, "temperature": 0.7 }));
        let refused = "Unsupported value: 'temperature' does not support 0.7 with this model.";
        assert!(drop_refused_setting(&mut body, refused));
        assert!(!drop_refused_setting(&mut body, refused));
        assert!(!drop_refused_setting(&mut body, "invalid model id"));
        assert_eq!(body, json!({ "model": "m", "max_completion_tokens": 10 }));
    }

    #[test]
    fn empty_text_never_reaches_the_messages_api() {
        let wire = to_anthropic_messages(&[
            Message::user_text("hi"),
            Message {
                role: Role::Assistant,
                content: vec![
                    Block::Text { text: String::new() },
                    Block::ToolUse { id: "t".into(), name: "calculator".into(), input: json!({}) },
                ],
            },
            Message { role: Role::Assistant, content: vec![Block::Text { text: " ".into() }] },
        ]);
        assert_eq!(wire.len(), 2);
        assert_eq!(wire[1]["content"].as_array().unwrap().len(), 1);
    }

    #[tokio::test]
    async fn stop_does_not_wait_for_a_silent_server() {
        let stop = Arc::new(AtomicBool::new(false));
        let flag = stop.clone();
        tokio::spawn(async move {
            tokio::time::sleep(std::time::Duration::from_millis(50)).await;
            flag.store(true, Ordering::Relaxed);
        });
        let started = std::time::Instant::now();
        let work = tokio::time::sleep(std::time::Duration::from_secs(30));
        assert!(matches!(until_stopped(work, &stop).await, Err(CoreError::Stopped)));
        assert!(started.elapsed().as_secs() < 5);
        let idle = AtomicBool::new(false);
        assert_eq!(until_stopped(async { 7 }, &idle).await.unwrap(), 7);
    }

    #[test]
    fn detects_common_output_token_limit_reasons() {
        for reason in ["max_tokens", "length", "max_output_tokens", "token_limit", " output_limit "] {
            assert!(is_output_limit_stop_reason(reason), "{reason}");
        }
    for reason in ["end_turn", "stop", "tool_use", "content_filter"] {
        assert!(!is_output_limit_stop_reason(reason), "{reason}");
    }
}

    #[test]
    fn proxy_for_url_accepts_supported_schemes() {
        // pure function — no process-global proxy state touched here
        assert!(proxy_for_url("http://127.0.0.1:7890").is_some());
        assert!(proxy_for_url("https://proxy.example:8080").is_some());
        assert!(proxy_for_url("socks5://127.0.0.1:1080").is_some());
    }

    #[test]
    fn proxy_for_url_ignores_bad_schemes() {
        assert!(proxy_for_url("ftp://x:1").is_none());
        assert!(proxy_for_url("127.0.0.1:7890").is_none());
        assert!(proxy_for_url("not a url").is_none());
    }

    #[test]
    fn chat_client_builds_with_and_without_proxy() {
        // Serializes against proxy.rs's global-state test.
        let _g = crate::proxy::PROXY_TEST_LOCK.lock().unwrap();
        let _a = chat_client();
        crate::proxy::set(Some("http://127.0.0.1:7890".into()));
        let _b = chat_client();
        crate::proxy::set(Some("broken-proxy-url".into()));
        let _c = chat_client(); // unparseable proxy → fall back to direct
        crate::proxy::set(None);
        let _d = chat_client();
        assert!(current_proxy().is_none());
    }

    #[test]
    fn non_stream_anthropic_response_must_have_terminal_reason() {
        let partial = json!({ "content": [{ "type": "text", "text": "partial" }] });
        assert!(matches!(turn_from_value(&partial), Err(CoreError::Api { status: 502, .. })));

        let complete = json!({ "stop_reason": "max_tokens", "content": [{ "type": "text", "text": "partial" }] });
        assert_eq!(turn_from_value(&complete).unwrap().stop_reason, "max_tokens");
    }

    #[test]
    fn non_stream_anthropic_rejects_invalid_tool_input() {
        let invalid = json!({
            "stop_reason": "tool_use",
            "content": [{ "type": "tool_use", "id": "t1", "name": "calculator", "input": null }]
        });
        assert!(matches!(turn_from_value(&invalid), Err(CoreError::Api { status: 502, .. })));
    }

    #[test]
    fn models_url_sits_next_to_the_chat_endpoint() {
        for (base, want) in [
            ("https://api.openai.com/v1", "https://api.openai.com/v1/models"),
            ("https://api.openai.com/v1/", "https://api.openai.com/v1/models"),
            ("https://api.atria-asi.ai", "https://api.atria-asi.ai/v1/models"),
            ("http://localhost:11434/v1", "http://localhost:11434/v1/models"),
            ("https://api.perplexity.ai/chat/completions", "https://api.perplexity.ai/v1/models"),
            ("https://api.z.ai/api/paas/v4", "https://api.z.ai/api/paas/v4/models"),
            (
                "https://generativelanguage.googleapis.com/v1beta/openai",
                "https://generativelanguage.googleapis.com/v1beta/openai/models",
            ),
            ("https://inference.dahl.global/v1", "https://inference.dahl.global/v1/models"),
        ] {
            assert_eq!(models_url(ApiKind::OpenAi, base), want, "{base}");
        }
        for (base, want) in [
            ("https://api.anthropic.com", "https://api.anthropic.com/v1/models?limit=1000"),
            ("https://api.atria-asi.ai/v1/messages", "https://api.atria-asi.ai/v1/models"),
            ("https://opencode.ai/inference/anthropic/v1", "https://opencode.ai/inference/anthropic/v1/models"),
        ] {
            assert_eq!(models_url(ApiKind::Anthropic, base), want, "{base}");
        }
    }

    #[test]
    fn model_ids_from_every_catalog_shape() {
        let ids = parse_model_ids;
        assert_eq!(
            ids(r#"{"data":[{"id":"b"},{"id":"a"},{"id":"a"},{"id":" "},{"name":"x"}]}"#),
            Some(vec!["a".to_string(), "b".to_string()])
        );
        assert_eq!(ids(r#"[{"id":"openai/gpt-4.1"}]"#), Some(vec!["openai/gpt-4.1".to_string()]));
        assert_eq!(
            ids(r#"{"data":[{"id":"models/gemini-2.5-flash"}]}"#),
            Some(vec!["gemini-2.5-flash".to_string()])
        );
        assert_eq!(ids(r#"{"object":"list","data":null}"#), Some(vec![]));
        assert_eq!(ids(r#"{"data":[]}"#), Some(vec![]));
        assert_eq!(ids(r#"{"error":{"message":"nope"}}"#), None);
        assert_eq!(ids("<!doctype html>"), None);
    }

    #[test]
    fn messages_url_normalizes() {
        for base in [
            "https://api.atria-asi.ai",
            "https://api.atria-asi.ai/",
            "https://api.atria-asi.ai/v1",
            "https://api.atria-asi.ai/v1/messages",
            "https://api.atria-asi.ai/messages",
        ] {
            assert_eq!(messages_url(base), "https://api.atria-asi.ai/v1/messages", "{base}");
        }
    }

    #[test]
    fn chat_url_normalizes() {
        assert_eq!(
            crate::openai::chat_completions_url("https://api.atria-asi.ai"),
            "https://api.atria-asi.ai/v1/chat/completions"
        );
        assert_eq!(
            crate::openai::chat_completions_url("https://api.atria-asi.ai/v1"),
            "https://api.atria-asi.ai/v1/chat/completions"
        );
        assert_eq!(
            crate::openai::chat_completions_url("https://api.openai.com/v1"),
            "https://api.openai.com/v1/chat/completions"
        );
        assert_eq!(
            crate::openai::chat_completions_url("https://api.atria-asi.ai/v1/chat/completions"),
            "https://api.atria-asi.ai/v1/chat/completions"
        );
        assert_eq!(
            crate::openai::chat_completions_url("https://generativelanguage.googleapis.com/v1beta/openai"),
            "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions"
        );
    }

    #[test]
    fn client_debug_never_prints_provider_or_github_secrets() {
        let mut cfg = ClientConfig::default();
        cfg.api_key = "model-api-secret".into();
        cfg.github_token = "github-pat-secret".into();
        let shown = format!("{cfg:?}");
        assert!(!shown.contains("model-api-secret"));
        assert!(!shown.contains("github-pat-secret"));
        assert!(shown.contains("<redacted>"));
    }
}
