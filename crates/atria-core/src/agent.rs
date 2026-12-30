//! The agent loop: model ⇄ tools until the model produces a final answer.

use crate::code::{
    at_home, code_tool_catalog, edit_as_write, environment_text, execute_code_tool, fit_catalog, needs_decision, Answer,
    CodeAccess, Decision,
};
use crate::client::{send, strip_thinking, is_output_limit_stop_reason, until_stopped, ClientConfig, CoreError, StreamEvent};
use crate::memory::MemoryStore;
use crate::tools::{
    apply_reviewed_edit, auto_file_write, auto_file_write_full_access, command_folder, execute_async_tool,
    execute_with_data_root, reject_pending_edit, run_direct, stage_file_write_full_access, staged_edit_id,
    validate_command, LiveBuffer, ToolOutcome, computer_tool_catalog, file_tool_catalog_for_access, github_tool_catalog_for_access,
    terminal_tool_catalog, tool_catalog, tool_label,
    web_tool_catalog_for_access,
};
use crate::types::{Block, Message, Role};
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

/// Safety cap on model⇄tool round-trips per user message.
/// 64 rounds covers long multi-step tasks (each round is one model call plus
/// its tool executions); the cap still bounds runaway loops.
pub const MAX_ROUNDS: u32 = 64;
/// Automatically request more output when the provider reports an output-token cap.
const MAX_OUTPUT_CONTINUATIONS: u32 = 3;
const CONTINUATION_PROMPT: &str = "Continue exactly from where the previous assistant message stopped at the output limit. Do not repeat already generated text. Finish the user's original request and preserve its format.";

/// The same name and the same arguments are the same call.
fn tool_key(name: &str, input: &serde_json::Value) -> String {
    format!("{name}{input}")
}

/// What the model is told when it asks for a call it already made in this task.
fn repeat_note(hits: u32, label: &str) -> String {
    format!(
        "[{label} already ran in this task {hits} time(s) and its answer is above. Calling it again gives the same result: change what you ask for, use another tool, or answer with what you have.]"
    )
}

fn tool_is_enabled(tools: &[serde_json::Value], name: &str) -> bool {
    tools.iter().any(|tool| tool.get("name").and_then(serde_json::Value::as_str) == Some(name))
}

/// Everything that happens while a turn is being generated.
#[derive(Debug, Clone)]
pub enum AgentEvent {
    /// A new model round started (1 = first answer attempt).
    Round(u32),
    /// Live generation deltas.
    Stream(StreamEvent),
    /// A tool call is running on the user's machine.
    ToolStart { id: String, name: String, label: String, input: serde_json::Value },
    /// A tool call finished.
    ToolEnd { id: String, name: String, label: String, ok: bool, output: String },
    /// What a running command printed since the last event.
    ToolOutput { id: String, text: String },
    /// A tool call waits for the user. `ask` goes back through
    /// [`crate::code::decide`]; `preview` is the diff of an edit.
    Approval { id: String, ask: String, preview: String },
    /// A transient failure is being retried (network / 5xx / 429).
    Retry { attempt: u32, message: String },
}

/// Final result of one user turn.
#[derive(Debug, Clone, Default)]
pub struct AgentOutput {
    /// New messages to append to the visible/persisted history.
    pub new_messages: Vec<Message>,
    /// Text of the final assistant message.
    pub final_text: String,
    /// Number of model rounds used.
    pub rounds: u32,
    pub input_tokens: u32,
    pub output_tokens: u32,
}

/// Transient failures worth retrying: network errors, timeouts, rate limits
/// and gateway hiccups (5xx) — plus "soft" queue/expiry errors that some
/// gateways (e.g. OmniRoute) hide behind a misleading HTTP 400:
/// `[504]: Request exceeded ... requestQueue.maxWaitMs ...`.
fn is_retryable(e: &CoreError) -> bool {
    match e {
        // A malformed address stays malformed.
        CoreError::Http(e) => !e.is_builder(),
        CoreError::Api { status, message } => {
            if matches!(status, 408 | 425 | 429 | 500 | 502 | 503 | 504 | 522 | 524 | 529) {
                return true;
            }
            let m = message.to_lowercase();
            m.contains("maxwaitms")
                || m.contains("rate-limit")
                || m.contains("rate limit")
                || m.contains("ratelimit")
                || m.contains("too many requests")
                || m.contains("queue")
                || m.contains("expiration")
                || m.contains("timeout")
                || m.contains("timed out")
                || m.contains("overloaded")
                || m.contains("temporarily")
                || m.contains("try again")
                || m.contains("[502]")
                || m.contains("[503]")
                || m.contains("[504]")
                || m.contains("[429]")
        }
        CoreError::Stopped => false,
    }
}

/// Which files a coding session may reach beyond the project.
fn file_scope(cfg: &ClientConfig, access: CodeAccess) -> (bool, bool) {
    if cfg.full_access_mode {
        (cfg.full_access_profile, cfg.full_access_system)
    } else {
        (cfg.codex_mode && access != CodeAccess::Read, false)
    }
}

const REJECTED: &str = "[ATRIA_REJECTED]\nThe user rejected this action; nothing was changed or run. Do not try the same thing another way. Go on with the rest of the task if that still makes sense, otherwise ask the user what they want instead.";

/// Show one action to the user and wait for their click. Stop withdraws it.
async fn ask_user(
    id: &str,
    preview: String,
    stop: &AtomicBool,
    emit: &mut impl FnMut(AgentEvent),
) -> Result<Answer, CoreError> {
    let mut decision = Decision::ask();
    emit(AgentEvent::Approval { id: id.to_string(), ask: decision.id.clone(), preview });
    until_stopped(decision.wait(), stop).await
}

/// Take what a command printed since the last look.
fn take_text(live: &LiveBuffer) -> String {
    let mut news = live.lock().unwrap_or_else(|e| e.into_inner());
    // A letter can arrive in two halves; its second half comes with the next look.
    let whole = match std::str::from_utf8(&news) {
        Err(e) if e.error_len().is_none() => e.valid_up_to(),
        _ => news.len(),
    };
    let text = String::from_utf8_lossy(&news[..whole]).to_string();
    news.drain(..whole);
    text
}

/// Run a command or script now and report its output while it runs.
async fn run_live(
    id: &str,
    name: &str,
    input: &serde_json::Value,
    cwd: &str,
    data_root: &Path,
    emit: &mut impl FnMut(AgentEvent),
) -> ToolOutcome {
    let live = LiveBuffer::default();
    let work = run_direct(name, input, cwd, data_root, Some(live.clone()));
    tokio::pin!(work);
    loop {
        let done = tokio::select! {
            done = &mut work => Some(done),
            _ = tokio::time::sleep(std::time::Duration::from_millis(250)) => None,
        };
        let text = take_text(&live);
        if !text.is_empty() {
            emit(AgentEvent::ToolOutput { id: id.to_string(), text });
        }
        if let Some(done) = done {
            return done;
        }
    }
}

/// One edit or command of a coding session (Codex mode or Full Access). Under
/// [`CodeAccess::Ask`] it is shown first and then really runs, so the model
/// goes on with the true result instead of a promise.
#[allow(clippy::too_many_arguments)]
async fn coding_action(
    cfg: &ClientConfig,
    access: &mut CodeAccess,
    id: &str,
    name: &str,
    input: &serde_json::Value,
    root: &Path,
    cwd: &str,
    data_root: &Path,
    stop: &AtomicBool,
    emit: &mut impl FnMut(AgentEvent),
) -> Result<ToolOutcome, CoreError> {
    let failed = |output: String| ToolOutcome { output, is_error: true };
    // These tools are not offered in this mode; a model that calls one anyway
    // gets no further than here.
    if *access == CodeAccess::Read {
        return Ok(failed(format!("{name} is not available: this session is read-only")));
    }
    let ask = *access == CodeAccess::Ask;
    let (home, system) = file_scope(cfg, *access);
    if matches!(name, "write_file" | "edit_file") {
        let input = if name == "edit_file" {
            match edit_as_write(input, root, home, system) {
                Ok(write) => write,
                Err(e) => return Ok(failed(e)),
            }
        } else {
            input.clone()
        };
        if !ask {
            return Ok(auto_file_write_full_access(&input, root, home, system, data_root));
        }
        let staged = stage_file_write_full_access(&input, root, home, system, data_root);
        let Some(edit) = staged_edit_id(&staged.output) else {
            return Ok(staged); // refused, or nothing to change
        };
        return match ask_user(id, staged.output.clone(), stop, emit).await {
            Ok(Answer::No) => {
                let _ = reject_pending_edit(&edit, data_root);
                Ok(failed(REJECTED.into()))
            }
            Ok(answer) => {
                if answer == Answer::All {
                    *access = CodeAccess::Auto;
                }
                Ok(apply_reviewed_edit(&staged.output, &edit, data_root))
            }
            Err(e) => {
                let _ = reject_pending_edit(&edit, data_root);
                Err(e)
            }
        };
    }
    if ask {
        // Nobody should be asked about a command that cannot run.
        if name != "run_code" {
            if let Err(e) = validate_command(input["command"].as_str().unwrap_or("")) {
                return Ok(failed(e));
            }
        }
        if let Err(e) = command_folder(input, cwd) {
            return Ok(failed(e));
        }
        match ask_user(id, String::new(), stop, emit).await? {
            Answer::No => return Ok(failed(REJECTED.into())),
            Answer::Yes => {}
            Answer::All => *access = CodeAccess::Auto,
        }
    }
    if name == "start_process" {
        return Ok(execute_code_tool(name, input, root).await.unwrap_or_else(|| failed("unknown tool".into())));
    }
    Ok(run_live(id, name, input, cwd, data_root, emit).await)
}

/// Run one agentic turn over `messages` (full history including the new user
/// message). Returns the new messages the agent produced.
pub async fn run_agent(
    cfg: &ClientConfig,
    mut messages: Vec<Message>,
    mem: &mut MemoryStore,
    stop: Arc<AtomicBool>,
    mut emit: impl FnMut(AgentEvent),
) -> Result<AgentOutput, CoreError> {
    let start_len = messages.len();
    let mut out = AgentOutput::default();
    let mut stripped_retry = false;
    // Whether the model may be shown screenshots; one that cannot see images
    // refuses the first one.
    let mut sees = cfg.kind != crate::client::ApiKind::DeepSeekWeb;
    let mut output_continuations = 0u32;
    // Every call of this task, with its answer and how often it was asked again.
    // Repeating the exact same search is how a run gets stuck: the model asks, gets
    // the same page, asks again. The second time it is answered from here instead of
    // from the network, with a line that tells it to move on.
    let mut called: std::collections::HashMap<String, (String, bool, u32)> = std::collections::HashMap::new();
    // MCP servers run local commands, so their tools are only advertised under
    // the explicit Full Access opt-in. The catalog is resolved once per turn.
    let mcp_tools = if cfg.full_access_mode && !cfg.mcp_servers.is_empty() {
        until_stopped(crate::mcp::catalog(&cfg.mcp_servers), &stop).await?
    } else {
        Default::default()
    };

    // In a coding session the actions below run here and now; `access` says
    // whether the user sees each one first ("accept all" lifts that).
    let coding = cfg.codex_mode || cfg.full_access_mode;
    let mut access = if cfg.full_access_mode {
        CodeAccess::Auto
    } else if cfg.codex_mode {
        cfg.code_access
    } else {
        CodeAccess::Read
    };
    let mut system = cfg.system.clone();
    system.push_str(&mcp_notes(&mcp_tools));
    if cfg.codex_mode && cfg.file_tools {
        let (root, _, _) = effective_roots(cfg);
        let (has_project, access, terminal) = (!cfg.project_root.trim().is_empty(), access, cfg.terminal_tools);
        let work = tokio::task::spawn_blocking(move || environment_text(&root, has_project, access, terminal));
        if let Ok(text) = until_stopped(work, &stop).await? {
            system = format!("{system}\n\n{text}");
        }
    }

    loop {
        if out.rounds >= MAX_ROUNDS {
            return Err(CoreError::Api {
                status: 508,
                message: format!(
                    "agent reached its safety limit of {MAX_ROUNDS} model/tool rounds before producing a final answer; split the task into smaller steps and retry"
                ),
            });
        }
        out.rounds += 1;
        emit(AgentEvent::Round(out.rounds));

        let mut tools = if cfg.tools { tool_catalog() } else { Vec::new() };
        if cfg.file_tools {
            // Codex mode (when Full Access is off) advertises the file trust of
            // the Full Access profile scope: automatic backed-up writes under
            // the user's home folder, no per-file approval, no system scope.
            let (home, system) = file_scope(cfg, access);
            tools.extend(file_tool_catalog_for_access(cfg.autonomous_mode, coding, home, system));
            tools.extend(code_tool_catalog(access, cfg.terminal_tools, cfg.codex_mode));
        }
        if cfg.web_tools {
            tools.extend(web_tool_catalog_for_access(cfg.autonomous_mode, cfg.full_access_mode));
        }
        if cfg.github_tools {
            tools.extend(github_tool_catalog_for_access(cfg.full_access_mode));
        }
        if cfg.full_access_mode && cfg.computer_tools {
            tools.extend(computer_tool_catalog());
        }
        if cfg.terminal_tools {
            // Staged for approval in ask/autonomous modes; direct (with full
            // chat logging) under the explicit Full Access opt-in or Codex
            // mode. Codex keeps the working folder anchored to the active
            // project (or workspace) via `command_cwd` below.
            tools.extend(terminal_tool_catalog(coding));
        }
        if coding {
            fit_catalog(&mut tools, access);
        }
        tools.extend(mcp_tools.tools.iter().cloned());
        let mut request_cfg = cfg.clone();
        request_cfg.tool_use_enabled = !tools.is_empty();
        request_cfg.system = system.clone();

        let mut attempt = 0u32;
        let mut turn = loop {
            let mut filt = crate::toolfmt::LiveFilter::default();
            let send_res = send(
                &request_cfg,
                &messages,
                &tools,
                |ev| match ev {
                    crate::client::StreamEvent::Text(t) => {
                        for piece in crate::toolfmt::LiveFilter::feed(&mut filt, &t) {
                            emit(AgentEvent::Stream(crate::client::StreamEvent::Text(piece)));
                        }
                    }
                    other => emit(AgentEvent::Stream(other)),
                },
                stop.clone(),
            )
            .await;
            match send_res {
                Ok(t) => {
                    for piece in crate::toolfmt::LiveFilter::finish(&mut filt) {
                        emit(AgentEvent::Stream(crate::client::StreamEvent::Text(piece)));
                    }
                    break t
                }
                Err(CoreError::Stopped) => return Err(CoreError::Stopped),
                // Some gateways reject thinking blocks on continuation — retry once
                // with a stripped history.
                Err(CoreError::Api { status, message })
                    if !stripped_retry
                        && status == 400
                        && message.to_lowercase().contains("thinking") =>
                {
                    stripped_retry = true;
                    strip_thinking(&mut messages);
                    continue;
                }
                Err(CoreError::Api { status, message }) if sees && refuses_pictures(status, &message) && drop_pictures(&mut messages[start_len..], 0) => {
                    sees = false;
                    if let Some(last) = messages.last_mut() {
                        last.content.push(Block::Text { text: BLIND_NOTE.into() });
                    }
                    continue;
                }
                // Transient failures (network, timeout, 429/5xx) — auto-retry with backoff.
                Err(e) if attempt < 3 && is_retryable(&e) => {
                    attempt += 1;
                    emit(AgentEvent::Retry { attempt, message: e.to_string() });
                    let wait = 1000u64 * (1u64 << (attempt - 1));
                    let mut waited = 0u64;
                    while waited < wait {
                        if stop.load(Ordering::Relaxed) {
                            return Err(CoreError::Stopped);
                        }
                        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
                        waited += 100;
                    }
                }
                Err(e) => return Err(e),
            }
        };
        stripped_retry = false;
        // ابزارهای جاسازی‌شده در متن (DSML / <tool>) را به ToolUse واقعی تبدیل کن
        crate::toolfmt::extract_tool_calls(&mut turn.message);
        // Without live streaming a whole round is reported at once, so its text is
        // on screen (and kept) even when a later round fails.
        if !cfg.stream && cfg.kind != crate::client::ApiKind::DeepSeekWeb {
            for block in &turn.message.content {
                match block {
                    Block::Thinking { thinking, .. } if !thinking.is_empty() => {
                        emit(AgentEvent::Stream(StreamEvent::Thinking(thinking.clone())));
                    }
                    Block::Text { text } if !text.is_empty() => emit(AgentEvent::Stream(StreamEvent::Text(text.clone()))),
                    _ => {}
                }
            }
        }
        // A finished answer that holds a tool call wants it run, whatever the
        // provider calls the ending: Ollama and Gemini say "stop" here.
        if !is_output_limit_stop_reason(&turn.stop_reason)
            && turn.message.content.iter().any(|b| matches!(b, Block::ToolUse { .. }))
        {
            turn.stop_reason = "tool_use".to_string();
        }

        out.input_tokens += turn.usage.input_tokens;
        out.output_tokens += turn.usage.output_tokens;

        if is_output_limit_stop_reason(&turn.stop_reason) {
            let has_tool_use = turn.message.content.iter().any(|block| matches!(block, Block::ToolUse { .. }));
            if has_tool_use {
                // A complete tool call can still be useful even when the provider used
                // its remaining output tokens immediately afterwards.
                turn.stop_reason = "tool_use".to_string();
            } else {
                if output_continuations >= MAX_OUTPUT_CONTINUATIONS {
                    return Err(CoreError::Api {
                        status: 422,
                        message: format!(
                            "answer reached the output limit {MAX_OUTPUT_CONTINUATIONS} times; raise the per-part output limit or continue in a new message"
                        ),
                    });
                }
                let mut partial = turn.message;
                partial.content.retain(|block| !matches!(block, Block::Thinking { .. }));
                if !partial.plain_text().trim().is_empty() {
                    messages.push(partial);
                }
                messages.push(Message::user_text(CONTINUATION_PROMPT));
                output_continuations += 1;
                continue;
            }
        }

        // Execute the enabled tools locally; file/network write policy follows the selected trust mode.
        // An active project folder (when the user set one) becomes the working
        // base for file tools, downloads and terminal commands.
        let (root, effective_downloads_root, command_cwd) = effective_roots(cfg);
        let root = root.as_path();
        let data_root = Path::new(&cfg.app_data);
        let mut results = Vec::new();
        let mut pictures = Vec::new();
        if turn.stop_reason == "tool_use" {
            for block in &turn.message.content {
                if stop.load(Ordering::Relaxed) {
                    return Err(CoreError::Stopped);
                }
                if let Block::ToolUse { id, name, input } = block {
                    let label = match mcp_tools.route(name) {
                        Some((server, tool)) => format!("MCP tool ({server} / {tool})"),
                        None => tool_label(name).to_string(),
                    };
                    emit(AgentEvent::ToolStart {
                        id: id.clone(),
                        name: name.clone(),
                        label: label.clone(),
                        input: input.clone(),
                    });
                    let tool_enabled = tool_is_enabled(&tools, &name);
                    let key = tool_key(name, input);
                    let res = if let Some((before, was_error, hits)) = called.get(&key).cloned() {
                        called.insert(key.clone(), (before.clone(), was_error, hits + 1));
                        ToolOutcome { output: format!("{before}\n\n{}", repeat_note(hits + 1, &label)), is_error: was_error }
                    } else if !tool_enabled {
                        crate::tools::ToolOutcome {
                            output: format!("tool {name:?} is disabled in the current settings"),
                            is_error: true,
                        }
                    } else if let Some((server_name, tool_name)) = mcp_tools.route(name) {
                        match cfg.mcp_servers.iter().find(|s| s.name == server_name) {
                            Some(server) => until_stopped(crate::mcp::call_tool(server, tool_name, input), &stop).await?,
                            None => crate::tools::ToolOutcome {
                                output: format!("MCP server {server_name:?} is no longer configured"),
                                is_error: true,
                            },
                        }
                    } else if coding && needs_decision(name) {
                        coding_action(cfg, &mut access, id, name, input, root, &command_cwd, data_root, &stop, &mut emit).await?
                    } else if coding && matches!(name.as_str(), "read_file" | "list_files" | "extract_text") {
                        let (home, system) = file_scope(cfg, access);
                        let (base, input) = at_home(input, root, home);
                        execute_with_data_root(name, &input, mem, &base, data_root, system)
                    } else if let Some(res) = until_stopped(execute_code_tool(name, input, root), &stop).await? {
                        res
                    } else if name == "write_file" && cfg.autonomous_mode {
                        auto_file_write(input, root, data_root)
                    } else if let Some(res) = {
                        let work = execute_async_tool(
                            name,
                            input,
                            &cfg.github_token,
                            cfg.autonomous_mode,
                            cfg.full_access_mode,
                            cfg.codex_mode,
                            &effective_downloads_root,
                            &command_cwd,
                            data_root,
                        );
                        // A change on its way to GitHub is not cut off.
                        if name == "github_propose_change" {
                            work.await
                        } else {
                            until_stopped(work, &stop).await?
                        }
                    } {
                        res
                    } else {
                        execute_with_data_root(name, input, mem, root, data_root, false)
                    };
                    called.entry(key).or_insert_with(|| (res.output.clone(), res.is_error, 0));
                    emit(AgentEvent::ToolEnd {
                        id: id.clone(),
                        name: name.clone(),
                        label,
                        ok: !res.is_error,
                        output: res.output.clone(),
                    });
                    if name == "screenshot" && !res.is_error && sees {
                        if let Some(data) = crate::desktop::picture(&res.output, data_root) {
                            pictures.push(Block::Image { data, media: "image/png".into() });
                        }
                    }
                    results.push(Block::ToolResult {
                        tool_use_id: id.clone(),
                        content: Some(res.output),
                        is_error: Some(res.is_error),
                    });
                }
            }
        }

        messages.push(turn.message);
        if results.is_empty() {
            break; // final answer
        }
        if !pictures.is_empty() {
            // Every request carries the pictures again: the newest and the one
            // before it are enough to see what changed.
            drop_pictures(&mut messages[start_len..], 1);
            results.append(&mut pictures);
        }
        messages.push(Message { role: Role::User, content: results });
    }

    out.new_messages = normalize_new_messages(messages.split_off(start_len));
    out.final_text = out
        .new_messages
        .iter()
        .rev()
        .find(|message| message.role == Role::Assistant)
        .map(Message::plain_text)
        .unwrap_or_default();
    Ok(out)
}

const BLIND_NOTE: &str = "[This model cannot see images, so the screenshot was not shown to it. Work with list_windows and the text of files instead, or tell the user where the screenshot was saved.]";

/// A provider that refuses a request because of the picture in it.
fn refuses_pictures(status: u16, message: &str) -> bool {
    let message = message.to_lowercase();
    matches!(status, 400 | 404 | 413 | 415 | 422) || ["image", "vision", "multimodal"].iter().any(|word| message.contains(word))
}

/// Remove the pictures from a run except in its newest `keep` messages that
/// have some. True when there was one to remove.
fn drop_pictures(messages: &mut [Message], keep: usize) -> bool {
    let mut dropped = false;
    let with_pictures = messages.iter_mut().rev().filter(|m| m.content.iter().any(|b| matches!(b, Block::Image { .. })));
    for message in with_pictures.skip(keep) {
        message.content.retain(|b| !matches!(b, Block::Image { .. }));
        dropped = true;
    }
    dropped
}

/// Resolve the working bases for one agent run: an optional active project
/// folder replaces the configured workspace for relative file paths, becomes
/// the web-download root (the user's "all work happens there" choice) and the
/// default terminal working directory.
/// What the model is told about the MCP servers before the first word: the words each
/// server sent with its tools, and the ones that stayed silent this time. Both are capped —
/// a server may answer with a page of text, and this goes into every request of the run.
pub(crate) fn mcp_notes(found: &crate::mcp::Catalog) -> String {
    let mut out = String::new();
    for (name, words) in &found.words {
        let words = words.trim();
        if words.is_empty() {
            continue;
        }
        let cut: String = words.chars().take(1200).collect();
        out.push_str(&format!("\n\nThe MCP server \"{name}\" says:\n{cut}"));
    }
    for (server, why) in &found.missing {
        out.push_str(&format!(
            "\n\nThe user's MCP server \"{server}\" gave no tools this time: {why}\nSay so if its tools are needed."
        ));
    }
    out
}

pub(crate) fn effective_roots(cfg: &ClientConfig) -> (std::path::PathBuf, String, String) {
    let project = cfg.project_root.trim().to_string();
    let base: std::path::PathBuf = if project.is_empty() {
        std::path::PathBuf::from(cfg.workspace.clone())
    } else {
        std::path::PathBuf::from(project.clone())
    };
    let downloads = if project.is_empty() {
        cfg.downloads_root.clone()
    } else {
        project
    };
    let cwd = base.to_string_lossy().to_string();
    (base, downloads, cwd)
}

fn normalize_new_messages(messages: Vec<Message>) -> Vec<Message> {
    let mut visible: Vec<Message> = Vec::new();
    for mut message in messages {
        if message.role == Role::User
            && matches!(message.content.as_slice(), [Block::Text { text }] if text == CONTINUATION_PROMPT)
        {
            continue;
        }
        // The chat keeps the name of a screenshot, not its picture.
        if message.role == Role::User {
            message.content.retain(|block| !matches!(block, Block::Image { .. }) && !matches!(block, Block::Text { text } if text == BLIND_NOTE));
        }
        if message.role == Role::Assistant {
            message.content.retain(|block| !matches!(block, Block::Thinking { .. }));
            let contains_tool_call = message.content.iter().any(|block| matches!(block, Block::ToolUse { .. }));
            if !contains_tool_call {
                if let Some(previous) = visible.last_mut() {
                    let previous_has_tool = previous.content.iter().any(|block| matches!(block, Block::ToolUse { .. }));
                    if previous.role == Role::Assistant && !previous_has_tool {
                        if let (Some(Block::Text { text: previous_text }), Some(Block::Text { text: next_text })) =
                            (previous.content.last_mut(), message.content.first())
                        {
                            previous_text.push_str(next_text);
                            message.content.remove(0);
                        }
                        previous.content.extend(message.content);
                        continue;
                    }
                }
            }
        }
        visible.push(message);
    }
    visible
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mcp_notes_pass_on_what_the_server_said_and_who_was_silent() {
        let mut found = crate::mcp::Catalog::default();
        found.words.push(("fs".into(), "  use absolute paths  ".into()));
        found.words.push(("quiet".into(), "   ".into()));
        found.words.push(("long".into(), "x".repeat(4000)));
        found.missing.push(("broken".into(), "The program was not found".into()));
        let notes = mcp_notes(&found);
        assert!(notes.contains("The MCP server \"fs\" says:\nuse absolute paths"), "{notes}");
        assert!(!notes.contains("quiet"), "{notes}");
        assert_eq!(notes.chars().filter(|c| *c == 'x').count(), 1200, "the words were not capped");
        assert!(notes.contains("broken") && notes.contains("was not found"), "{notes}");
    }

    #[test]
    fn screenshots_go_to_the_model_but_not_into_the_chat() {
        let shot = |n: usize| Message {
            role: Role::User,
            content: vec![
                Block::ToolResult { tool_use_id: n.to_string(), content: Some("[ATRIA_SCREENSHOT:shot-1.png]".into()), is_error: Some(false) },
                Block::Image { data: "QQ==".into(), media: "image/png".into() },
            ],
        };
        let mut messages: Vec<Message> = (0..3).map(shot).collect();
        assert!(drop_pictures(&mut messages, 1));
        assert_eq!(messages.iter().map(|m| m.content.len()).collect::<Vec<_>>(), [1, 1, 2]);
        assert!(!drop_pictures(&mut messages, 1));
        messages[2].content.push(Block::Text { text: BLIND_NOTE.into() });
        let kept = normalize_new_messages(messages.clone());
        assert!(kept.iter().all(|m| matches!(m.content.as_slice(), [Block::ToolResult { .. }])));
        assert!(drop_pictures(&mut messages, 0) && !drop_pictures(&mut messages, 0));
        assert!(refuses_pictures(400, "bad request") && refuses_pictures(500, "Image input is not supported"));
        assert!(!refuses_pictures(429, "slow down") && !refuses_pictures(401, "bad key"));
    }

    #[test]
    fn capped_answers_continue_without_leaking_internal_prompt_or_split_bubbles() {
        let messages = vec![
            Message {
                role: Role::Assistant,
                content: vec![
                    Block::Thinking { thinking: "private reasoning".into(), signature: None },
                    Block::Text { text: "A long answer, part one. ".into() },
                ],
            },
            Message::user_text(CONTINUATION_PROMPT),
            Message {
                role: Role::Assistant,
                content: vec![
                    Block::Thinking { thinking: "more private reasoning".into(), signature: None },
                    Block::Text { text: "Part two.".into() },
                ],
            },
        ];
        let visible = normalize_new_messages(messages);
        assert_eq!(visible.len(), 1);
        assert_eq!(visible[0].plain_text(), "A long answer, part one. Part two.");
        assert!(visible[0].content.iter().all(|block| !matches!(block, Block::Thinking { .. })));
    }

    #[test]
    fn the_same_call_twice_is_one_call_and_says_so() {
        let a = tool_key("web_search", &serde_json::json!({ "query": "release notes" }));
        let b = tool_key("web_search", &serde_json::json!({ "query": "release notes" }));
        let c = tool_key("web_search", &serde_json::json!({ "query": "release assets" }));
        assert_eq!(a, b);
        assert_ne!(a, c);
        let note = repeat_note(2, "Web search");
        assert!(note.contains("2 time(s)") && note.contains("Web search") && note.contains("another tool"));
    }

    #[test]
    fn agent_round_cap_is_extended_and_output_continuation_is_bounded() {
        assert_eq!(MAX_ROUNDS, 64);
        assert_eq!(MAX_OUTPUT_CONTINUATIONS, 3);
    }

    #[test]
    fn disabled_tool_families_are_not_executable_from_stale_model_calls() {
        let web = crate::tools::web_tool_catalog();
        let github = crate::tools::github_tool_catalog();
        assert!(tool_is_enabled(&web, "web_search"));
        assert!(!tool_is_enabled(&web, "github_propose_change"));
        assert!(!tool_is_enabled(&[], "web_search"));
        assert!(tool_is_enabled(&github, "github_propose_change"));
    }

    #[tokio::test]
    async fn an_action_waits_for_the_click_and_then_really_runs() {
        let root = std::env::temp_dir().join(format!("atria-ask-{}", crate::tools::new_id("t")));
        let data = root.join("data");
        let project = root.join("project");
        std::fs::create_dir_all(&project).unwrap();
        std::fs::write(project.join("a.txt"), "one\ntwo\n").unwrap();
        let cfg = ClientConfig { codex_mode: true, code_access: CodeAccess::Ask, ..ClientConfig::default() };
        let stop = AtomicBool::new(false);
        let cwd = project.to_string_lossy().to_string();
        let mut access = CodeAccess::Ask;
        let edit = serde_json::json!({ "path": "a.txt", "old_text": "two", "new_text": "2" });
        let run = serde_json::json!({ "command": "echo hello" });
        for (answer, name, input) in [
            (Answer::No, "edit_file", &edit),
            (Answer::Yes, "edit_file", &edit),
            (Answer::No, "run_command", &run),
            (Answer::All, "run_command", &run),
        ] {
            let mut shown = Vec::new();
            let mut emit = |ev: AgentEvent| match ev {
                AgentEvent::Approval { id, ask, preview } => {
                    assert_eq!(id, "call-1");
                    if name == "edit_file" {
                        assert!(preview.contains("-two\n+2\n"), "{preview}");
                    }
                    assert!(crate::code::decide(&ask, answer));
                }
                AgentEvent::ToolOutput { text, .. } => shown.push(text),
                _ => {}
            };
            let done = coding_action(&cfg, &mut access, "call-1", name, input, &project, &cwd, &data, &stop, &mut emit).await.unwrap();
            assert_eq!(done.is_error, answer == Answer::No, "{}", done.output);
            assert_eq!(done.output.contains("[ATRIA_REJECTED]"), answer == Answer::No);
            if name == "edit_file" {
                let now = std::fs::read_to_string(project.join("a.txt")).unwrap();
                assert_eq!(now, if answer == Answer::No { "one\ntwo\n" } else { "one\n2\n" });
                assert_eq!(done.output.contains("[ATRIA_BACKUP:"), answer != Answer::No, "{}", done.output);
                assert!(!done.output.contains("[ATRIA_PENDING_EDIT:"));
                assert_eq!(std::fs::read_dir(data.join("pending-edits")).unwrap().count(), 0);
            } else if answer != Answer::No {
                assert!(done.output.contains("hello") && shown.concat().contains("hello"), "{} / {shown:?}", done.output);
            }
        }
        assert_eq!(access, CodeAccess::Auto, "accept all lifts the question");
        // Stop while the question is open: the edit is dropped.
        let mut access = CodeAccess::Ask;
        let edit = serde_json::json!({ "path": "a.txt", "content": "x" });
        let mut emit = |_: AgentEvent| stop.store(true, Ordering::Relaxed);
        let ended = coding_action(&cfg, &mut access, "call-1", "write_file", &edit, &project, &cwd, &data, &stop, &mut emit).await;
        assert!(matches!(ended, Err(CoreError::Stopped)));
        assert_eq!(std::fs::read_dir(data.join("pending-edits")).unwrap().count(), 0);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn live_output_never_splits_a_letter() {
        let live = LiveBuffer::default();
        let bytes = "سلام".as_bytes();
        live.lock().unwrap().extend_from_slice(&bytes[..3]);
        assert_eq!(take_text(&live), "س");
        live.lock().unwrap().extend_from_slice(&bytes[3..]);
        assert_eq!(take_text(&live), "لام");
        live.lock().unwrap().extend_from_slice(&[0xff, b'a']);
        assert_eq!(take_text(&live), "\u{fffd}a");
    }

    #[test]
    fn strip_removes_thinking_only() {
        let mut msgs = vec![Message {
            role: Role::Assistant,
            content: vec![Block::Thinking { thinking: "x".into(), signature: Some("s".into()) }],
        }];
        strip_thinking(&mut msgs);
        assert!(msgs[0].content.iter().all(|b| !matches!(b, Block::Thinking { .. })));
        assert_eq!(msgs[0].content.len(), 1); // placeholder
    }
}

    #[test]
    fn project_root_replaces_workspace_when_set() {
        let mut cfg = ClientConfig::default();
        cfg.workspace = "/home/u/atria/workspace".into();
        cfg.downloads_root = "/home/u/Downloads".into();
        let (root, downloads, cwd) = effective_roots(&cfg);
        assert_eq!(root.to_string_lossy(), "/home/u/atria/workspace");
        assert_eq!(downloads, "/home/u/Downloads");
        assert_eq!(cwd, "/home/u/atria/workspace");

        cfg.project_root = "D:/projects/tafriki".into();
        let (root, downloads, cwd) = effective_roots(&cfg);
        assert_eq!(root.to_string_lossy(), "D:/projects/tafriki");
        assert_eq!(downloads, "D:/projects/tafriki");
        assert_eq!(cwd, "D:/projects/tafriki");
    }

#[cfg(test)]
mod retry_tests {
    use super::is_retryable;
    use crate::client::CoreError;

    fn api(status: u16, message: &str) -> CoreError {
        CoreError::Api { status, message: message.to_string() }
    }

    #[test]
    fn retries_gateway_status_codes() {
        for st in [408u16, 429, 500, 502, 503, 504] {
            assert!(is_retryable(&api(st, "x")), "status {st} should retry");
        }
    }

    #[test]
    fn retries_soft_queue_timeouts_hidden_in_400() {
        // The reported OmniRoute bottleneck error: HTTP 400 wrapping a local [504].
        let e = api(400, "[504]: Request exceeded OmniRoute's local rate-limit execution expiration (legacy resilienceSettings.requestQueue.maxWaitMs=15000ms)");
        assert!(is_retryable(&e));
        assert!(is_retryable(&api(400, "Rate limit exceeded, please try again")));
        assert!(is_retryable(&api(400, "upstream timeout while waiting in queue")));
        assert!(is_retryable(&api(503, "The service is temporarily overloaded")));
    }

    #[test]
    fn does_not_retry_real_client_errors() {
        assert!(!is_retryable(&api(400, "invalid model id")));
        assert!(!is_retryable(&api(401, "invalid api key")));
        assert!(!is_retryable(&api(404, "model not found")));
        assert!(!is_retryable(&CoreError::Stopped));
    }


}
