//! IPC layer between the webview UI and the `atria-core` engine.

use atria_core::{
    run_agent, AgentEvent, ApiKind, ClientConfig, CoreError, McpServer, MemoryStore, Message, Note,
    StreamEvent,
};
use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use tauri::{AppHandle, Emitter, Manager, State};

/// Shared app state (managed in `main.rs`).
pub struct AppState {
    pub stop: Arc<AtomicBool>,
    pub running: Arc<AtomicBool>,
    pub mem_path: PathBuf,
}

/// Request payload from the UI (settings + full conversation history).
#[derive(Debug, Clone, Deserialize)]
pub struct ChatPayload {
    pub api_key: String,
    pub base_url: String,
    pub model: String,
    pub max_tokens: u32,
    pub temperature: f32,
    pub system: String,
    pub tools_enabled: bool,
    pub stream: bool,
    pub messages: Vec<Message>,
    /// "anthropic" (Messages API) or "openai" (Chat Completions).
    #[serde(default)]
    pub kind: String,
    /// Enable local file tools; writes are staged unless an automatic mode is explicitly selected.
    #[serde(default)]
    pub file_tools: bool,
    /// Provider-independent public web tools.
    #[serde(default = "default_true")]
    pub web_tools: bool,
    /// GitHub read and mutation tools (staged for approval unless Full Access is enabled).
    #[serde(default = "default_true")]
    pub github_tools: bool,
    /// Bounded autonomy: automatic public URL launches and backed-up workspace-only file writes; GitHub stays staged.
    #[serde(default)]
    pub autonomous_mode: bool,
    /// Explicit opt-in: no per-action approvals for currently supported tools.
    #[serde(default)]
    pub full_access_mode: bool,
    /// When Full Access is on, allow backed-up writes under the Windows user profile (excluding protected paths).
    #[serde(default = "default_true")]
    pub full_access_profile: bool,
    /// Full Access: file tools accept absolute system paths (guarded).
    #[serde(default)]
    pub full_access_system: bool,
    /// Full Access: bounded system tools (read-only system info + Windows Settings pages).
    #[serde(default = "default_true")]
    pub computer_tools: bool,
    /// Terminal tool: staged for approval in ask modes, direct under Full Access.
    #[serde(default = "default_true")]
    pub terminal_tools: bool,
    /// Optional active project folder: working base for files/downloads/commands.
    #[serde(default)]
    pub project_root: String,
    /// Download root for Full Access web downloads; empty means the user's Desktop.
    #[serde(default)]
    pub downloads_root: String,
    /// Workspace root for the file tools.
    #[serde(default)]
    pub workspace: String,
    /// DeepSeek-web: DeepThink toggle (default on).
    #[serde(default = "default_true")]
    pub thinking: bool,
    /// How much thinking the model is asked for: "", "low", "medium" or "high".
    /// Empty is what every version before this one meant, and what a free API key should
    /// get: thinking tokens are billed like any other output token.
    #[serde(default)]
    pub think_level: String,
    /// Codex mode (programming section): the coding trust tier. Terminal and
    /// script commands run immediately (working folder = active project or
    /// workspace, always logged) and file writes apply automatically with
    /// backup under the user's home folder. Web/GitHub/MCP gating is
    /// unchanged. The UI also appends the mode's system block.
    #[serde(default)]
    pub codex_mode: bool,
    /// Codex mode: "read" (look only), "ask" (each edit and command waits for
    /// a click) or "auto".
    #[serde(default)]
    pub code_access: String,
    /// DeepSeek-web: web-search toggle.
    #[serde(default)]
    pub web_search: bool,
    /// DeepSeek-web: session id to reuse (keeps the site-side chat alive).
    #[serde(default)]
    pub session_id: String,
    /// Configured MCP servers (stdio). Advertised to the model only under Full Access.
    #[serde(default)]
    pub mcp_servers: Vec<McpServer>,
}

fn default_true() -> bool {
    true
}

/// Payload of the `atria:done` event.
#[derive(Debug, Clone, Serialize)]
pub struct DonePayload {
    pub new_messages: Vec<Message>,
    pub final_text: String,
    pub rounds: u32,
    pub input_tokens: u32,
    pub output_tokens: u32,
    /// DeepSeek-web session actually used (persist per conversation).
    pub session_id: String,
}

/// Live model catalog of a provider, asked in the dialect the connection uses.
#[tauri::command]
pub async fn list_models(base: String, key: String, kind: String) -> Result<Vec<String>, String> {
    atria_core::client::list_models(ApiKind::parse(&kind), &base, &key).await.map_err(|e| e.to_string())
}

/// Probe a provider/model with a tiny, non-streaming request.
#[tauri::command]
pub async fn test_connection(base: String, key: String, model: String, kind: String) -> Result<serde_json::Value, String> {
    if model.trim().is_empty() && kind != "deepseek_web" {
        return Err("Choose a model first".into());
    }
    let started = std::time::Instant::now();
    let cfg = ClientConfig {
        api_key: key,
        base_url: base,
        model: if model.trim().is_empty() { "deepseek-chat".into() } else { model.clone() },
        max_tokens: 64,
        temperature: 0.0,
        system: "Reply with a short connection-test acknowledgement only.".into(),
        stream: false,
        tools: false,
        tool_use_enabled: false,
        kind: ApiKind::parse(&kind),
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
        web_thinking: false,
        web_search: false,
        web_session: String::new(),
        web_session_out: None,
        mcp_servers: Vec::new(),
    };
    let messages = [Message::user_text("Reply with OK.")];
    let stop = Arc::new(AtomicBool::new(false));
    let turn = atria_core::send(&cfg, &messages, &[], |_| {}, stop).await.map_err(|e| e.to_string())?;
    Ok(serde_json::json!({
        "ok": true,
        "model": model,
        "latency_ms": started.elapsed().as_millis(),
        "reply": turn.message.plain_text().chars().take(160).collect::<String>(),
        "input_tokens": turn.usage.input_tokens,
        "output_tokens": turn.usage.output_tokens,
        "stop_reason": turn.stop_reason,
    }))
}

/// Apply/reject a staged file edit, or restore a backup, under ~/.atria.
#[tauri::command]
pub fn file_apply_edit(id: String, state: State<'_, AppState>) -> Result<String, String> {
    let root = state.mem_path.parent().unwrap_or_else(|| std::path::Path::new("."));
    atria_core::tools::apply_pending_edit(&id, root)
}

#[tauri::command]
pub fn file_reject_edit(id: String, state: State<'_, AppState>) -> Result<(), String> {
    let root = state.mem_path.parent().unwrap_or_else(|| std::path::Path::new("."));
    atria_core::tools::reject_pending_edit(&id, root)
}

#[tauri::command]
pub fn file_restore_backup(id: String, state: State<'_, AppState>) -> Result<String, String> {
    let root = state.mem_path.parent().unwrap_or_else(|| std::path::Path::new("."));
    atria_core::tools::restore_file_backup(&id, root)
}

/// The picture behind a `screenshot` call in the chat, as base64 PNG.
#[tauri::command]
pub async fn screenshot_read(name: String, state: State<'_, AppState>) -> Result<String, String> {
    let root = state.mem_path.parent().unwrap_or_else(|| std::path::Path::new(".")).to_path_buf();
    tokio::task::spawn_blocking(move || atria_core::desktop::read_screenshot(&name, &root)).await.map_err(|e| e.to_string())?
}

/// Validate and store a fresh GitHub credential in the current Windows user's Credential Manager.
#[tauri::command]
pub async fn github_connect(token: String, state: State<'_, AppState>) -> Result<atria_core::github::GithubIdentity, String> {
    let token = token.trim().to_string();
    if token.is_empty() || token.len() > 2500 {
        return Err("The GitHub token is not valid".into());
    }
    let identity = atria_core::github::identity(&token).await?;
    let root = state.mem_path.parent().unwrap_or_else(|| std::path::Path::new("."));
    crate::secrets::set(root, "github-api-token", &token)?;
    Ok(identity)
}

#[tauri::command]
pub async fn github_status(state: State<'_, AppState>) -> Result<Option<atria_core::github::GithubIdentity>, String> {
    let root = state.mem_path.parent().unwrap_or_else(|| std::path::Path::new("."));
    let Some(token) = crate::secrets::get(root, "github-api-token")? else { return Ok(None) };
    atria_core::github::identity(&token).await.map(Some)
}

#[tauri::command]
pub fn github_disconnect(state: State<'_, AppState>) -> Result<(), String> {
    let root = state.mem_path.parent().unwrap_or_else(|| std::path::Path::new("."));
    crate::secrets::delete(root, "github-api-token")
}

/// Apply/reject staged GitHub changes. The token is reloaded inside Rust and never returned to JS.
#[tauri::command]
pub async fn github_apply_action(id: String, state: State<'_, AppState>) -> Result<String, String> {
    let root = state.mem_path.parent().unwrap_or_else(|| std::path::Path::new("."));
    let token = crate::secrets::get(root, "github-api-token")?.ok_or("No GitHub token is saved in Settings")?;
    atria_core::github::apply_pending_action(&id, &token, root).await
}

#[tauri::command]
pub fn github_reject_action(id: String, state: State<'_, AppState>) -> Result<(), String> {
    let root = state.mem_path.parent().unwrap_or_else(|| std::path::Path::new("."));
    atria_core::github::reject_pending_action(&id, root)
}

#[tauri::command]
pub fn open_pending_url(id: String, state: State<'_, AppState>) -> Result<String, String> {
    let root = state.mem_path.parent().unwrap_or_else(|| std::path::Path::new("."));
    atria_core::web::open_pending_url(&id, root)
}

#[tauri::command]
pub fn reject_pending_url(id: String, state: State<'_, AppState>) -> Result<(), String> {
    let root = state.mem_path.parent().unwrap_or_else(|| std::path::Path::new("."));
    atria_core::web::reject_pending_url(&id, root)
}

/// Apply a staged terminal command after the user approved it in the chat.
/// Runs on a worker thread so a long command cannot block the UI thread.
#[tauri::command]
pub async fn command_apply_command(id: String, state: State<'_, AppState>) -> Result<String, String> {
    let root = state
        .mem_path
        .parent()
        .unwrap_or_else(|| std::path::Path::new("."))
        .to_path_buf();
    tokio::task::spawn_blocking(move || atria_core::tools::apply_pending_command(&id, &root, atria_core::tools::COMMAND_TIMEOUT_SECS))
        .await
        .map_err(|e| e.to_string())?
}

/// Stop an approved command that is still running.
#[tauri::command]
pub fn command_stop_command(id: String) {
    atria_core::tools::stop_approved_command(&id);
}

#[tauri::command]
pub fn command_reject_command(id: String, state: State<'_, AppState>) -> Result<(), String> {
    let root = state.mem_path.parent().unwrap_or_else(|| std::path::Path::new("."));
    atria_core::tools::reject_pending_command(&id, root)
}

/// Store provider credentials in the current Windows user’s Credential Manager.
#[tauri::command]
pub fn secret_set(id: String, value: String, state: State<'_, AppState>) -> Result<(), String> {
    let root = state.mem_path.parent().unwrap_or_else(|| std::path::Path::new("."));
    crate::secrets::set(root, &id, &value)
}

#[tauri::command]
pub fn secret_get(id: String, state: State<'_, AppState>) -> Result<Option<String>, String> {
    let root = state.mem_path.parent().unwrap_or_else(|| std::path::Path::new("."));
    crate::secrets::get(root, &id)
}

#[tauri::command]
pub fn secret_delete(id: String, state: State<'_, AppState>) -> Result<(), String> {
    let root = state.mem_path.parent().unwrap_or_else(|| std::path::Path::new("."));
    crate::secrets::delete(root, &id)
}

/// Test one MCP server: handshake + `tools/list`. The result lists the tools
/// the server would expose (they only become active while Full Access is on).
#[tauri::command]
pub async fn mcp_test_server(server: McpServer) -> Result<serde_json::Value, String> {
    // `probe` rather than `list_tools`: the card says who answered, not only how many.
    let p = atria_core::mcp::probe(&server).await?;
    Ok(serde_json::json!({
        "ok": true,
        "name": server.name,
        "server": p.server,
        "version": p.version,
        "instructions": p.instructions,
        "ms": p.ms,
        "tools": p.tools.iter().map(|t| serde_json::json!({
            "name": t.name,
            "description": t.description,
            "input_schema": t.input_schema,
        })).collect::<Vec<_>>(),
    }))
}

/// An uploaded file: where its copy is and, for a document, what it says.
#[derive(Debug, Clone, Serialize)]
pub struct StashedFile {
    path: String,
    text: Option<String>,
}

/// A plain file name for the copy. Long names are cut before the extension,
/// which the tools need to recognise the file.
fn stash_name(name: &str) -> String {
    let base = name.rsplit(['/', '\\']).next().unwrap_or(name).trim();
    let plain = |text: &str, max: usize| -> String {
        text.chars().take(max).map(|c| if c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.') { c } else { '_' }).collect()
    };
    match base.rsplit_once('.') {
        Some((stem, ext)) if !stem.is_empty() && ext.chars().count() <= 10 => format!("{}.{}", plain(stem, 69), plain(ext, 10)),
        _ if base.is_empty() => "upload".into(),
        _ => plain(base, 80),
    }
}

/// Keep a copy of an uploaded (non-image) file in `~/.atria/uploads` and read
/// the text out of a document. The page sends that text with the message.
#[tauri::command]
pub async fn files_stash(name: String, b64: String) -> Result<StashedFile, String> {
    const MAX_BYTES: usize = 10 * 1024 * 1024;
    let clean = stash_name(&name);
    let bytes = base64::engine::Engine::decode(
        &base64::engine::general_purpose::STANDARD,
        b64.trim(),
    )
    .map_err(|e| format!("The file content is not valid: {e}"))?;
    if bytes.len() > MAX_BYTES {
        return Err("The file is larger than 10 MB".into());
    }
    let dir = atria_root().join("uploads");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let path = dir.join(format!("{}_{clean}", std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0)));
    std::fs::write(&path, &bytes).map_err(|e| e.to_string())?;
    // A damaged PDF must not take the app down with it.
    let text = tokio::task::spawn_blocking(move || atria_core::tools::attachment_text(&name, &bytes)).await.unwrap_or(None);
    Ok(StashedFile { path: path.to_string_lossy().to_string(), text })
}

/// Abort the in-flight generation.
#[tauri::command]
pub fn chat_stop(state: State<'_, AppState>) {
    state.stop.store(true, Ordering::Relaxed);
    atria_core::tools::stop_running_commands();
}

// ---------------------------------------------------------------------------
// Codex: the project beside the chat, background processes, and the user's
// answer to an action that waits for it.
// ---------------------------------------------------------------------------

/// The folder a chat works in: its project, or Atria's own workspace.
fn work_dir(root: &str) -> PathBuf {
    if root.trim().is_empty() {
        atria_root().join("workspace")
    } else {
        PathBuf::from(root.trim())
    }
}

/// Look at the disk without holding up the interface.
async fn off_thread<T: Send + 'static>(work: impl FnOnce() -> T + Send + 'static) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(work).await.map_err(|e| e.to_string())
}

/// `answer`: "yes", "all" (do not ask again during this answer) or "no".
/// False when the action no longer waits.
#[tauri::command]
pub fn code_decide(id: String, answer: String) -> bool {
    use atria_core::code::Answer;
    let answer = match answer.as_str() {
        "yes" => Answer::Yes,
        "all" => Answer::All,
        _ => Answer::No,
    };
    atria_core::code::decide(&id, answer)
}

#[tauri::command]
pub async fn project_overview(root: String) -> Result<atria_core::code::Overview, String> {
    off_thread(move || atria_core::code::overview(&work_dir(&root))).await
}

#[tauri::command]
pub async fn project_entries(root: String, path: String) -> Result<Vec<atria_core::code::Entry>, String> {
    off_thread(move || atria_core::code::entries(&work_dir(&root), &path)).await?
}

#[tauri::command]
pub async fn project_file(root: String, path: String) -> Result<String, String> {
    off_thread(move || atria_core::code::file_text(&work_dir(&root), &path)).await?
}

#[tauri::command]
pub async fn project_diff(root: String, path: String) -> Result<String, String> {
    off_thread(move || atria_core::code::change_diff(&work_dir(&root), &path)).await?
}

/// Files for the «@» list in the composer.
#[tauri::command]
pub async fn project_suggest(root: String, query: String) -> Result<Vec<String>, String> {
    off_thread(move || atria_core::code::suggest_files(&work_dir(&root), &query, 30)).await
}

#[tauri::command]
pub async fn code_processes() -> Result<Vec<atria_core::code::ProcessInfo>, String> {
    off_thread(atria_core::code::list_processes).await
}

#[tauri::command]
pub async fn code_process_output(id: String) -> Result<String, String> {
    off_thread(move || atria_core::code::process_tail(&id)).await?
}

#[tauri::command]
pub async fn code_process_stop(id: String) -> Result<String, String> {
    off_thread(move || atria_core::code::stop_any_process(&id)).await?
}

/// Run one line the user typed in the terminal of the workbench.
#[tauri::command]
pub async fn terminal_run(root: String, cwd: String, command: String) -> Result<atria_core::code::TerminalStep, String> {
    off_thread(move || {
        let folder = work_dir(&root);
        if root.trim().is_empty() {
            std::fs::create_dir_all(&folder).map_err(|e| e.to_string())?;
        }
        atria_core::code::terminal_run(&folder, &cwd, &command)
    })
    .await?
}

/// The user's answer to a running command; without a text its input ends.
#[tauri::command]
pub async fn terminal_answer(id: String, text: Option<String>) -> Result<(), String> {
    off_thread(move || atria_core::code::terminal_answer(&id, text.as_deref())).await?
}

/// Check the latest public release after verifying its Ed25519 signature.
#[tauri::command]
pub async fn update_check() -> Result<crate::updates::UpdateStatus, String> {
    crate::updates::check().await
}

/// Download a release only after signature and SHA-256 verification, then
/// replace the running executable after the current process exits.
#[tauri::command]
pub async fn update_install(app: AppHandle) -> Result<(), String> {
    let (_version, staged) = crate::updates::download_verified_executable().await?;
    let target = std::env::current_exe().map_err(|e| format!("cannot locate Atria executable: {e}"))?;
    crate::updates::launch_replacement(&staged, &target, std::process::id())?;
    app.exit(0);
    Ok(())
}

/// Static app info for the UI (about panel, badges).
#[tauri::command]
pub fn app_meta() -> serde_json::Value {
    let version = env!("CARGO_PKG_VERSION");
    serde_json::json!({
        "name": "Atria",
        "version": version,
        "default_model": "Atria-Dawn-Preview",
        "engine": format!("Rust {} · Tauri 2", version),
        "os": std::env::consts::OS,
        "arch": std::env::consts::ARCH,
        // How this computer is updated, and which file of a release it wants.
        "updater": if cfg!(windows) { "self" } else { "package" },
        "platform_asset": crate::updates::platform_asset_name(version),
        "cli_asset": if cfg!(windows) { "atria-cli.exe" } else if cfg!(target_os = "macos") { "atria-cli" } else { "atria-cli-linux-x86_64" },
        // The fingerprint of the key that signs a release, for comparison.
        "signing_key": crate::updates::signing_key_fingerprint(),
    })
}

/// List saved memory notes.
#[tauri::command]
pub fn memory_list(state: State<'_, AppState>) -> Vec<Note> {
    MemoryStore::open(&state.mem_path).notes().to_vec()
}

/// Save one note the user typed on the memory page.
#[tauri::command]
pub fn memory_add(title: String, content: String, state: State<'_, AppState>) -> Result<(), String> {
    let (title, content) = (title.trim().to_string(), content.trim().to_string());
    if title.is_empty() || content.is_empty() {
        return Err("A note needs a title and a text".into());
    }
    MemoryStore::open(&state.mem_path).add(title, content)
}

/// Delete one note; it is identified by its full content, not by position.
#[tauri::command]
pub fn memory_delete(title: String, content: String, ts: String, state: State<'_, AppState>) -> Result<bool, String> {
    MemoryStore::open(&state.mem_path).remove(&title, &content, &ts)
}

/// Clear all memory notes.
#[tauri::command]
pub fn memory_clear(state: State<'_, AppState>) -> Result<(), String> {
    MemoryStore::open(&state.mem_path).clear()
}


/* ---------------- on-disk storage: ~/.atria (chats + workspace + memory) ---------------- */

/// User home directory (Windows `USERPROFILE`, Unix `HOME`).
fn home_dir() -> PathBuf {
    std::env::var("USERPROFILE")
        .or_else(|_| std::env::var("HOME"))
        .map(PathBuf::from)
        .unwrap_or_else(|_| PathBuf::from("."))
}

/// `C:\Users\<user>\.atria` (or `~/.atria`) — like official AI apps.
pub fn atria_root() -> PathBuf {
    home_dir().join(".atria")
}

fn ensure_dirs() -> std::io::Result<(PathBuf, PathBuf, PathBuf)> {
    let root = atria_root();
    let chats = root.join("chats");
    let ws = root.join("workspace");
    std::fs::create_dir_all(&chats)?;
    std::fs::create_dir_all(&ws)?;
    Ok((root, chats, ws))
}

/// Folder layout for the UI storage panel.
#[tauri::command]
pub fn dirs_info() -> Result<serde_json::Value, String> {
    let (root, chats, ws) = ensure_dirs().map_err(|e| e.to_string())?;
    Ok(serde_json::json!({
        "root": root.to_string_lossy(),
        "chats": chats.to_string_lossy(),
        "workspace": ws.to_string_lossy(),
        "memory": root.join("memory.json").to_string_lossy(),
    }))
}

/// Where the Full Access web-download tools will put files for a given
/// configured root (empty = default Desktop detection). Resolves exactly the
/// same way the tools do, so Settings can show the effective folder — or the
/// reason resolution fails.
#[tauri::command]
pub fn downloads_root_info(configured: String) -> Result<serde_json::Value, String> {
    let root = atria_root();
    let data_root = root.join("data");
    let configured = configured.trim().to_string();
    match atria_core::downloads::resolve_download_root(&configured, &data_root) {
        Ok(resolved) => Ok(serde_json::json!({
            "configured": configured,
            "resolved": resolved.to_string_lossy().to_string(),
            "error": null,
        })),
        Err(e) => Ok(serde_json::json!({
            "configured": configured,
            "resolved": null,
            "error": e,
        })),
    }
}

/// Load every saved conversation (`~/.atria/chats/*.json`).
#[tauri::command(async)]
pub fn chats_load() -> Result<Vec<String>, String> {
    let (_, chats, _) = ensure_dirs().map_err(|e| e.to_string())?;
    let mut out = Vec::new();
    if let Ok(rd) = std::fs::read_dir(&chats) {
        for entry in rd.flatten() {
            let p = entry.path();
            if p.extension().and_then(|s| s.to_str()) == Some("json") {
                if let Ok(txt) = std::fs::read_to_string(&p) {
                    out.push(txt);
                }
            }
        }
    }
    Ok(out)
}

/// One conversation file to persist.
#[derive(Debug, Clone, Deserialize)]
pub struct ChatFile {
    pub id: String,
    pub data: String,
}

/// Atomic sync of changed conversations + removal of deleted ones.
#[tauri::command(async)]
pub fn chats_sync(files: Vec<ChatFile>, remove: Vec<String>) -> Result<(), String> {
    let (_, chats, _) = ensure_dirs().map_err(|e| e.to_string())?;
    sync_chats(&chats, files, remove)
}

/// One file that cannot be written does not hold back the others; the page
/// tries the whole list again when anything failed.
fn sync_chats(chats: &std::path::Path, files: Vec<ChatFile>, remove: Vec<String>) -> Result<(), String> {
    let file = |id: &str| chats.join(format!("{}.json", atria_core::store::sanitize_file_id(id)));
    let mut failed = Vec::new();
    for f in files {
        failed.extend(atria_core::store::write_atomic(&file(&f.id), f.data.as_bytes()).err());
    }
    for id in remove {
        let path = file(&id);
        match std::fs::remove_file(&path) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => failed.push(format!("{}: {e}", path.display())),
            _ => {}
        }
    }
    if failed.is_empty() { Ok(()) } else { Err(failed.join("\n")) }
}

/// v0.29.0: export one conversation as a Markdown file. Opens the system
/// "Save" dialog; returns the saved path, or `None` when the user cancelled.
/// The Markdown itself is composed by the UI (it owns the message model).
#[tauri::command]
pub async fn conv_export(
    app: AppHandle,
    markdown: String,
    suggested_name: String,
) -> Result<Option<String>, String> {
    let name = if suggested_name.trim().is_empty() {
        "goftegou.md".to_string()
    } else {
        suggested_name.trim().to_string()
    };
    save_with_dialog(app, name, markdown.into_bytes()).await
}

/// v0.38.0: save one block of code. The name the page suggests carries the
/// extension of the language, so Python code arrives as a `.py` file.
#[tauri::command]
pub async fn code_save(
    app: AppHandle,
    text: String,
    suggested_name: String,
) -> Result<Option<String>, String> {
    let name = if suggested_name.trim().is_empty() {
        "code.txt".to_string()
    } else {
        suggested_name.trim().to_string()
    };
    save_with_dialog(app, name, text.into_bytes()).await
}

/// The system "Save" dialog and the write, shared by both exporters. `None` is
/// a dialog the user cancelled.
///
/// The dialog runs on the main thread. Waiting for the answer there would
/// freeze the window (and never return on macOS), so the reply is waited for
/// on a worker.
async fn save_with_dialog(app: AppHandle, name: String, bytes: Vec<u8>) -> Result<Option<String>, String> {
    use tauri_plugin_dialog::DialogExt;
    let (tx, rx) = std::sync::mpsc::channel();
    app.dialog()
        .file()
        .set_file_name(&name)
        .save_file(move |path| {
            let _ = tx.send(path);
        });
    // Two layers here: the worker thread itself, then the channel the dialog
    // answer arrives on.
    let chosen = tokio::task::spawn_blocking(move || rx.recv())
        .await
        .map_err(|e| format!("save worker stopped: {e}"))?
        .map_err(|e| format!("save dialog closed: {e}"))?;
    let Some(fp) = chosen else {
        return Ok(None);
    };
    let path = fp.into_path().map_err(|e| format!("cannot resolve save path: {e}"))?;
    std::fs::write(&path, &bytes)
        .map_err(|e| format!("cannot write the file: {e}"))?;
    Ok(Some(path.to_string_lossy().to_string()))
}

/// Open the `~/.atria` folder in the system file manager.
#[tauri::command]
pub fn reveal_dir() -> Result<(), String> {
    let (root, _, _) = ensure_dirs().map_err(|e| e.to_string())?;
    #[cfg(target_os = "windows")]
    let spawned = std::process::Command::new("explorer").arg(&root).spawn();
    #[cfg(target_os = "macos")]
    let spawned = std::process::Command::new("open").arg(&root).spawn();
    #[cfg(all(unix, not(target_os = "macos")))]
    let spawned = std::process::Command::new("xdg-open").arg(&root).spawn();
    spawned.map(|_| ()).map_err(|e| e.to_string())
}

/// Open a link the user clicked in a chat, in the default browser. Unlike the
/// agent, the user may also open a site that runs on this computer.
#[tauri::command]
pub fn open_link(url: String) -> Result<(), String> {
    atria_core::web::open_clicked_link(&url)
}

/// Reveal an existing directory in the OS file manager (v0.24.0 model
/// library + image gallery). Only existing directories are opened.
#[tauri::command]
pub fn reveal_path(path: PathBuf) -> Result<(), String> {
    if !path.is_dir() {
        return Err("This path is not an existing folder".into());
    }
    #[cfg(target_os = "windows")]
    let spawned = std::process::Command::new("explorer").arg(&path).spawn();
    #[cfg(target_os = "macos")]
    let spawned = std::process::Command::new("open").arg(&path).spawn();
    #[cfg(all(unix, not(target_os = "macos")))]
    let spawned = std::process::Command::new("xdg-open").arg(&path).spawn();
    spawned.map(|_| ()).map_err(|e| e.to_string())
}

/// Start one agentic turn. Returns immediately; progress is streamed through
/// `atria:*` events and finalized with `atria:done` / `atria:error` /
/// `atria:stopped`.
#[tauri::command]
pub async fn chat_send(
    app: AppHandle,
    state: State<'_, AppState>,
    payload: ChatPayload,
) -> Result<(), String> {
    if state.running.swap(true, Ordering::SeqCst) {
        return Err("Another answer is still being written".to_string());
    }
    state.stop.store(false, Ordering::Relaxed);

    let stop = state.stop.clone();
    let running = state.running.clone();
    let mem_path = state.mem_path.clone();
    let workspace = if payload.workspace.trim().is_empty() {
        atria_root().join("workspace").to_string_lossy().to_string()
    } else {
        payload.workspace.clone()
    };
    let sess_out = std::sync::Arc::new(std::sync::Mutex::new(String::new()));

    let watcher_app = app.clone();
    let watcher_running = state.running.clone();
    let task = tauri::async_runtime::spawn(async move {
        let app_data_path = mem_path.parent().unwrap_or_else(|| std::path::Path::new("."));
        // The credential is loaded natively and is used only for api.github.com requests.
        // It is never added to the conversation, tool arguments, or frontend payload.
        let github_token = crate::secrets::get(app_data_path, "github-api-token")
            .ok().flatten().unwrap_or_default();
        let cfg = ClientConfig {
            api_key: payload.api_key,
            base_url: payload.base_url,
            model: payload.model,
            max_tokens: payload.max_tokens.clamp(256, 65_536),
            temperature: payload.temperature.clamp(0.0, 1.0),
            system: payload.system,
            stream: payload.stream,
            tools: payload.tools_enabled,
            tool_use_enabled: false, // derived from enabled catalogs in the agent loop
            kind: ApiKind::parse(&payload.kind),
            file_tools: payload.file_tools,
            workspace,
            app_data: app_data_path.to_string_lossy().to_string(),
            web_tools: payload.web_tools,
            github_tools: payload.github_tools,
            github_token,
            autonomous_mode: payload.autonomous_mode,
            full_access_mode: payload.full_access_mode,
            full_access_profile: payload.full_access_profile,
            full_access_system: payload.full_access_system,
            computer_tools: payload.computer_tools,
            terminal_tools: payload.terminal_tools,
            project_root: payload.project_root.trim().to_string(),
            codex_mode: payload.codex_mode,
            code_access: atria_core::code::CodeAccess::parse(&payload.code_access),
            downloads_root: payload.downloads_root.trim().to_string(),
            reasoning: atria_core::Reasoning::parse(&payload.think_level),
            // The web site has one switch for this, so any level above none turns it on.
            web_thinking: payload.thinking || atria_core::Reasoning::parse(&payload.think_level).on(),
            web_search: payload.web_search,
            web_session: payload.session_id,
            web_session_out: Some(sess_out.clone()),
            mcp_servers: payload.mcp_servers,
        };
        let mut mem = MemoryStore::open(&mem_path);

        let result = run_agent(
            &cfg,
            payload.messages,
            &mut mem,
            stop,
            |ev| emit_agent_event(&app, ev),
        )
        .await;

        running.store(false, Ordering::SeqCst);
        match result {
            Ok(out) => {
                let _ = app.emit(
                    "atria:done",
                    DonePayload {
                        new_messages: out.new_messages,
                        final_text: out.final_text,
                        rounds: out.rounds,
                        input_tokens: out.input_tokens,
                        output_tokens: out.output_tokens,
                        session_id: sess_out.lock().map(|g| g.clone()).unwrap_or_default(),
                    },
                );
            }
            Err(CoreError::Stopped) => {
                let _ = app.emit("atria:stopped", serde_json::json!({}));
            }
            Err(e) => {
                let _ = app.emit("atria:error", serde_json::json!({ "message": e.to_string() }));
            }
        }
    });
    // If the turn dies without an answer, say so and free the engine; before,
    // the app refused every later message until it was restarted.
    tauri::async_runtime::spawn(async move {
        if let Err(e) = task.await {
            watcher_running.store(false, Ordering::SeqCst);
            let _ = watcher_app.emit(
                "atria:error",
                serde_json::json!({ "message": format!("the engine stopped unexpectedly: {e}") }),
            );
        }
    });

    Ok(())
}

/// Window controls for the frameless titlebar.
#[tauri::command]
pub fn close_win(app: AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.close();
    }
}

#[tauri::command]
pub fn minimize_win(app: AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.minimize();
    }
}

/// The size of everything in the window, for people who want larger text. The
/// webview scales itself, so the page lays itself out again at the new size.
#[tauri::command]
pub fn ui_zoom(app: AppHandle, factor: f64) -> Result<(), String> {
    let window = app.get_webview_window("main").ok_or("the main window is gone")?;
    window.set_zoom(factor.clamp(0.8, 1.6)).map_err(|e| format!("cannot change the text size: {e}"))
}

#[tauri::command]
pub fn maximize_win(app: AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        if w.is_maximized().unwrap_or(false) {
            let _ = w.unmaximize();
        } else {
            let _ = w.maximize();
        }
    }
}

fn emit_agent_event(app: &AppHandle, ev: AgentEvent) {
    match ev {
        AgentEvent::Round(n) => {
            let _ = app.emit("atria:round", serde_json::json!({ "round": n }));
        }
        AgentEvent::Stream(StreamEvent::Thinking(delta)) => {
            let _ = app.emit("atria:thinking", serde_json::json!({ "delta": delta }));
        }
        AgentEvent::Stream(StreamEvent::Text(delta)) => {
            let _ = app.emit("atria:text", serde_json::json!({ "delta": delta }));
        }
        AgentEvent::Stream(StreamEvent::ToolStart { id, name }) => {
            let _ = app.emit("atria:tool_pending", serde_json::json!({ "id": id, "name": name }));
        }
        AgentEvent::Stream(StreamEvent::ToolArgs { id, n }) => {
            let _ = app.emit("atria:tool_args", serde_json::json!({ "id": id, "n": n }));
        }
        AgentEvent::ToolStart { id, name, label, input } => {
            let _ = app.emit(
                "atria:tool_start",
                serde_json::json!({ "id": id, "name": name, "label": label, "input": input }),
            );
        }
        AgentEvent::Retry { attempt, message } => {
            let _ = app.emit(
                "atria:retry",
                serde_json::json!({ "attempt": attempt, "message": message }),
            );
        }
        AgentEvent::ToolEnd { id, name, label, ok, output } => {
            let _ = app.emit(
                "atria:tool_end",
                serde_json::json!({ "id": id, "name": name, "label": label, "ok": ok, "output": output }),
            );
        }
        AgentEvent::ToolOutput { id, text } => {
            let _ = app.emit("atria:tool_output", serde_json::json!({ "id": id, "text": text }));
        }
        AgentEvent::Approval { id, ask, preview } => {
            let _ = app.emit("atria:approval", serde_json::json!({ "id": id, "ask": ask, "preview": preview }));
        }
    }
}

// ---------------------------------------------------------------------------
// v0.18.0: clipboard, run-finished notification, GitHub repo status,
// memory extraction, drag-drop file reading, and the task scheduler.
// ---------------------------------------------------------------------------

/// Read the system clipboard (Windows only; elsewhere a friendly error).
#[tauri::command]
pub fn clipboard_read() -> Result<String, String> {
    crate::winos::clipboard_text()
}

/// Flash the taskbar icon + information beep (run finished while unfocused).
#[tauri::command]
pub fn notify_run_done(app: AppHandle) {
    #[cfg(windows)]
    {
        use tauri::Manager;
        let hwnd = app
            .get_webview_window("main")
            .and_then(|w| w.hwnd().ok())
            .map(|h| h.0 as isize);
        crate::winos::flash_and_beep(hwnd);
    }
    #[cfg(not(windows))]
    {
        let _ = app;
    }
}

/// One-line GitHub repository status for the project "repo" card.
#[tauri::command]
pub async fn github_repo_info(owner: String, repo: String, state: State<'_, AppState>) -> Result<String, String> {
    let owner = owner.trim().to_string();
    let repo = repo.trim().to_string();
    if owner.is_empty() || repo.is_empty() {
        return Err("The owner/repo form is not complete".into());
    }
    let root = state.mem_path.parent().unwrap_or_else(|| std::path::Path::new("."));
    let token = crate::secrets::get(root, "github-api-token").ok().flatten().unwrap_or_default();
    atria_core::github::repository(&owner, &repo, &token).await
}

/// Explicit memory extraction (🧠 button / auto-memory): a small direct
/// model call returns JSON facts, which are then saved to the memory store.
#[tauri::command]
pub async fn memory_extract(payload: serde_json::Value, state: State<'_, AppState>) -> Result<Vec<Note>, String> {
    let text = payload["text"].as_str().unwrap_or("").to_string();
    let api_key = payload["api_key"].as_str().unwrap_or("").to_string();
    let base_url = payload["base_url"].as_str().unwrap_or("").to_string();
    let model = payload["model"].as_str().unwrap_or("").to_string();
    let kind = payload["kind"].as_str().unwrap_or("anthropic").to_string();
    let max = payload["max"].as_u64().unwrap_or(5) as usize;
    if text.trim().is_empty() {
        return Ok(Vec::new());
    }
    let mem_root = state.mem_path.clone();
    let cfg = ClientConfig {
        api_key,
        base_url,
        model,
        max_tokens: 1024,
        temperature: 0.1,
        system: String::new(),
        stream: false,
        tools: false,
        tool_use_enabled: false,
        kind: ApiKind::parse(&kind),
        file_tools: false,
        workspace: mem_root.parent().unwrap_or_else(|| std::path::Path::new(".")).join("workspace").to_string_lossy().to_string(),
        app_data: mem_root.parent().unwrap_or_else(|| std::path::Path::new(".")).to_string_lossy().to_string(),
        web_tools: false,
        github_tools: false,
        github_token: String::new(),
        autonomous_mode: false,
        full_access_mode: false,
        full_access_profile: false,
        full_access_system: false,
        computer_tools: false,
        terminal_tools: false,
        project_root: String::new(),
        codex_mode: false,
        code_access: Default::default(),
        downloads_root: String::new(),
        reasoning: Default::default(),
        web_thinking: false,
        web_search: false,
        web_session: String::new(),
        web_session_out: None,
        mcp_servers: Vec::new(),
    };
    let facts = atria_core::extract_memory_facts(&cfg, &text, max).await?;
    let mut saved: Vec<Note> = Vec::new();
    if !facts.is_empty() {
        let mut mem = MemoryStore::open(&state.mem_path);
        let before = mem.notes().len();
        for (title, content) in facts {
            mem.add(title, content)?;
        }
        saved = mem.notes().to_vec().into_iter().skip(before).collect();
    }
    Ok(saved)
}

#[derive(Debug, Clone, Serialize)]
pub struct FileReadOut {
    pub name: String,
    pub size: u64,
    /// "text" | "binary" | "image"
    pub kind: String,
    /// Inline UTF-8 text for small text files.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
    /// Base64 for images and small binaries (uploaded as attachments).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub b64: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

const MAX_DROP_TEXT: u64 = 200 * 1024;
const MAX_DROP_BINARY: u64 = 10 * 1024 * 1024;

fn file_read_binary(name: String, size: u64, bytes: &[u8]) -> FileReadOut {
    let b64 = base64::engine::Engine::encode(&base64::engine::general_purpose::STANDARD, bytes);
    FileReadOut { name, size, kind: "binary".into(), text: None, b64: Some(b64), error: None }
}

/// Read files dropped onto the window (paths arrive via the drag-drop event).
#[tauri::command(async)]
pub fn files_read(paths: Vec<String>) -> Vec<FileReadOut> {
    paths.into_iter().take(10).map(|raw| {
        let p = std::path::PathBuf::from(&raw);
        let name = p
            .file_name()
            .map(|n| n.to_string_lossy().to_string())
            .unwrap_or_else(|| raw.clone());
        let out = match std::fs::metadata(&p) {
            Ok(meta) if meta.is_file() => {
                let size = meta.len();
                let ext = p.extension().and_then(|e| e.to_str()).map(str::to_ascii_lowercase).unwrap_or_default();
                let is_image = ["png", "jpg", "jpeg", "gif", "webp", "bmp"].contains(&ext.as_str());
                if is_image {
                    if size > MAX_DROP_BINARY {
                        FileReadOut { name, size, kind: "image".into(), text: None, b64: None, error: Some("The image is larger than 10 MB".into()) }
                    } else {
                        match std::fs::read(&p) {
                            Ok(bytes) => FileReadOut {
                                name,
                                size,
                                kind: "image".into(),
                                text: None,
                                b64: Some(base64::engine::Engine::encode(&base64::engine::general_purpose::STANDARD, &bytes)),
                                error: None,
                            },
                            Err(e) => FileReadOut { name, size, kind: "image".into(), text: None, b64: None, error: Some(format!("The image could not be read: {e}")) },
                        }
                    }
                } else if size > MAX_DROP_BINARY {
                    FileReadOut { name, size, kind: "binary".into(), text: None, b64: None, error: Some("The file is larger than 10 MB".into()) }
                } else {
                    match std::fs::read(&p) {
                        // Small UTF-8 files go into the message; anything else is
                        // attached as a file (up to the limit above).
                        Ok(bytes) => match String::from_utf8(bytes) {
                            Ok(t) if size <= MAX_DROP_TEXT => {
                                FileReadOut { name, size, kind: "text".into(), text: Some(t), b64: None, error: None }
                            }
                            Ok(t) => file_read_binary(name, size, t.as_bytes()),
                            Err(e) => file_read_binary(name, size, e.as_bytes()),
                        },
                        Err(e) => FileReadOut { name, size, kind: "binary".into(), text: None, b64: None, error: Some(format!("The file could not be read: {e}")) },
                    }
                }
            }
            Ok(_) => FileReadOut { name, size: 0, kind: "binary".into(), text: None, b64: None, error: Some("Only regular files are allowed".into()) },
            Err(e) => FileReadOut { name, size: 0, kind: "binary".into(), text: None, b64: None, error: Some(format!("The file could not be opened: {e}")) },
        };
        out
    }).collect()
}

// ---- Scheduler commands ---------------------------------------------------

#[tauri::command]
pub fn schedule_list() -> Vec<crate::scheduler::ScheduledJob> {
    crate::scheduler::load_jobs(&crate::commands::atria_root())
}

#[tauri::command]
pub fn schedule_upsert(job: crate::scheduler::ScheduledJob) -> Result<Vec<crate::scheduler::ScheduledJob>, String> {
    let id_ok = !job.id.is_empty() && job.id.len() <= 96 && job.id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_');
    if !id_ok {
        return Err("The task ID is not valid".into());
    }
    if job.label.trim().is_empty() || job.label.chars().count() > 200 {
        return Err("The task name is empty or too long".into());
    }
    if job.prompt.trim().is_empty() || job.prompt.chars().count() > 4_000 {
        return Err("The task text is empty or too long".into());
    }
    if crate::scheduler::next_run_epoch(&job).is_none() {
        return Err("The run time must be in ISO-8601 form (for example 2026-10-23T09:30:00Z)".into());
    }
    let root = crate::commands::atria_root();
    let _guard = crate::scheduler::jobs_lock();
    let mut jobs = crate::scheduler::load_jobs(&root);
    match jobs.iter_mut().find(|j| j.id == job.id) {
        Some(j) => *j = job,
        None => jobs.push(job),
    }
    if jobs.len() > 32 {
        return Err("At most 32 scheduled tasks are allowed".into());
    }
    crate::scheduler::save_jobs(&root, &jobs)?;
    Ok(jobs)
}

#[tauri::command]
pub fn schedule_delete(id: String) -> Result<Vec<crate::scheduler::ScheduledJob>, String> {
    let root = crate::commands::atria_root();
    let _guard = crate::scheduler::jobs_lock();
    let mut jobs = crate::scheduler::load_jobs(&root);
    jobs.retain(|j| j.id != id);
    crate::scheduler::save_jobs(&root, &jobs)?;
    Ok(jobs)
}

#[tauri::command]
pub fn schedule_set_connection(conn: crate::scheduler::SchedulerConn) -> Result<(), String> {
    if conn.base_url.trim().is_empty() || conn.model.trim().is_empty() {
        return Err("The connection for scheduled tasks needs a base URL and a model".into());
    }
    crate::scheduler::save_conn(&crate::commands::atria_root(), &conn)
}

#[tauri::command]
pub fn schedule_clear_connection() {
    crate::scheduler::clear_conn(&crate::commands::atria_root());
}

#[tauri::command]
pub fn schedule_has_connection() -> bool {
    crate::scheduler::load_conn(&crate::commands::atria_root()).is_some()
}

/// Result lines not yet mirrored into the ⏰ chat (app was closed at fire time).
#[tauri::command]
pub fn schedule_unprocessed() -> Vec<crate::scheduler::ScheduleResult> {
    crate::scheduler::read_log(&crate::commands::atria_root())
}

/// Mark log entries up to (and including) `ran_at` as mirrored.
#[tauri::command]
pub fn schedule_ack(ran_at: String) -> usize {
    crate::scheduler::ack_log(&crate::commands::atria_root(), &ran_at)
}

#[cfg(test)]
mod tests {
    use super::{files_read, stash_name, sync_chats, ChatFile};

    #[test]
    fn long_upload_names_keep_their_extension() {
        assert_eq!(stash_name("C:\\docs\\report 1.pdf"), "report_1.pdf");
        let long = stash_name(&format!("{}.docx", "گ".repeat(200)));
        assert!(long.len() <= 80 && long.ends_with("_.docx"), "{long}");
        assert_eq!(stash_name(".env"), ".env");
        assert_eq!(stash_name("  "), "upload");
    }

    #[test]
    fn one_chat_that_cannot_be_saved_does_not_block_the_rest() {
        let dir = std::env::temp_dir().join(format!("atria-chat-sync-{}", std::process::id()));
        // A folder sits where the first file belongs.
        std::fs::create_dir_all(dir.join("a.json")).unwrap();
        std::fs::write(dir.join("gone.json"), "{}").unwrap();
        let chat = |id: &str| ChatFile { id: id.into(), data: format!("{{\"id\":\"{id}\"}}") };
        let result = sync_chats(&dir, vec![chat("a"), chat("b")], vec!["gone".into(), "never-saved".into()]);
        assert!(result.unwrap_err().contains("a.json"));
        assert_eq!(std::fs::read_to_string(dir.join("b.json")).unwrap(), "{\"id\":\"b\"}");
        assert!(!dir.join("gone.json").exists());
        assert!(sync_chats(&dir, vec![chat("b")], vec![]).is_ok());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn dropped_files_between_200kb_and_10mb_are_attached() {
        let dir = std::env::temp_dir().join(format!("atria-drop-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let write = |name: &str, bytes: &[u8]| {
            let p = dir.join(name);
            std::fs::write(&p, bytes).unwrap();
            p.to_string_lossy().to_string()
        };
        let small = write("note.txt", "سلام".as_bytes());
        let big_text = write("big.log", "x".repeat(300 * 1024).as_bytes());
        let pdf = write("doc.pdf", &vec![0xFFu8; 300 * 1024]);
        let out = files_read(vec![small, big_text, pdf, dir.to_string_lossy().to_string()]);
        assert_eq!(out[0].text.as_deref(), Some("سلام"));
        for f in &out[1..3] {
            assert_eq!(f.kind, "binary", "{}", f.name);
            assert!(f.error.is_none() && f.b64.is_some(), "{}", f.name);
        }
        assert!(out[3].error.is_some(), "a folder is not a file");
        let _ = std::fs::remove_dir_all(&dir);
    }
}
