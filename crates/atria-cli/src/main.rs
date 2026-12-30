//! Atria CLI — a Claude-Code-style terminal agent over `atria-core`.
//!
//! English UI. Same engine and same `~/.atria` data as the desktop app
//! (memory included).
//!
//! Usage:
//!   atria-cli                         interactive session (REPL)
//!   atria-cli "one-shot prompt"       single turn, then exit
//!   echo "text" | atria-cli           one-shot prompt from stdin
//!   atria-cli --init                  write a starter ~/.atria/cli.json
//!   atria-cli --config PATH           use an alternate config file
//!   atria-cli --model NAME            override the configured model
//!   atria-cli --provider NAME         openai|anthropic|deepseek|groq|openrouter|gemini|ollama|deepseekweb
//!   atria-cli --full                  Claude-Code style: terminal + computer + files in the current directory
//!   atria-cli --fa | --en             Persian/RTL UI (right-to-left) | English UI (default)
//!   atria-cli --update                self-update from the latest GitHub release (SHA-256 verified)
//!   atria-cli --tools | --no-tools    force the tool loop on/off
//!   atria-cli --version               print version and build time
//!
//! The API key is read from the ATRIA_API_KEY environment variable only —
//! it is never written to disk. Inside the REPL, `/key <value>` can set it
//! for the current session only.

use std::io::{IsTerminal, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use serde_json::Value;

#[derive(serde::Deserialize, serde::Serialize, Clone)]
struct CliConfig {
    base_url: String,
    model: String,
    #[serde(default)]
    kind: String,
    /// Persian/RTL UI mode. English is the default; persisted in cli.json.
    #[serde(default)]
    fa: bool,
}

/* ---------------- language (English default; --fa / /fa switches to Persian/RTL) ---------------- */

static FA_MODE: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

fn fa() -> bool {
    FA_MODE.load(Ordering::Relaxed)
}

fn set_fa(b: bool) {
    FA_MODE.store(b, Ordering::Relaxed);
}

/// Persian lines are prefixed with a right-to-left mark so terminals render them RTL.
fn rtl(s: &str) -> String {
    if fa() {
        format!("\u{200F}{s}")
    } else {
        s.to_string()
    }
}

/// Pick the Persian string when FA mode is on, English otherwise.
macro_rules! tx {
    ($en:expr, $fa:expr) => {
        if fa() { $fa } else { $en }
    };
}

/// Persist the language choice into the CLI config file (best effort).
fn save_fa(cfg_path: &Path, b: bool) {
    let mut v: serde_json::Value = match std::fs::read_to_string(cfg_path) {
        // A file with a slip in it keeps the user's settings; leave it alone.
        Ok(text) => match serde_json::from_str(text.trim_start_matches('\u{feff}')) {
            Ok(v) => v,
            Err(_) => return,
        },
        Err(_) => serde_json::json!({
            "base_url": "https://api.openai.com/v1",
            "model": "gpt-4o-mini",
            "kind": "openai"
        }),
    };
    if let Some(obj) = v.as_object_mut() {
        obj.insert("fa".into(), serde_json::json!(b));
    }
    let text = serde_json::to_string_pretty(&v).unwrap_or_default();
    let _ = std::fs::create_dir_all(cfg_path.parent().unwrap_or_else(|| Path::new(".")));
    let _ = atria_core::store::write_atomic(cfg_path, text.as_bytes());
}

/* ---------------- argument parsing ---------------- */

struct Args {
    prompt: Option<String>,
    tools: Option<bool>,
    init: bool,
    config: PathBuf,
    model: Option<String>,
    provider: Option<String>,
    full: bool,
    update: bool,
    version: bool,
    help: bool,
    fa: Option<bool>,
    /// A misspelled option must not be sent to the model as a question.
    unknown: Option<String>,
}

fn parse_args(args: &[String]) -> Args {
    let mut out = Args {
        prompt: None,
        tools: None,
        init: false,
        config: default_cfg_path(),
        model: None,
        provider: None,
        full: false,
        update: false,
        version: false,
        help: false,
        fa: None,
        unknown: None,
    };
    let mut i = 0;
    let mut only_text = false;
    while i < args.len() {
        match args[i].as_str() {
            "--" if !only_text => only_text = true,
            flag if !only_text && !KNOWN_FLAGS.contains(&flag) && flag.starts_with("--") && !flag.contains(char::is_whitespace) => {
                out.unknown.get_or_insert_with(|| flag.to_string());
            }
            text if only_text => add_text(&mut out.prompt, text),
            "--tools" => out.tools = Some(true),
            "--no-tools" => out.tools = Some(false),
            "--init" => out.init = true,
            "--help" | "-h" => out.help = true,
            "--version" | "-V" => out.version = true,
            "--update" => out.update = true,
            "--full" | "--dangerous" | "--everything" => out.full = true,
            "--fa" => out.fa = Some(true),
            "--en" => out.fa = Some(false),
            "--provider" | "--prov" => {
                i += 1;
                if i < args.len() {
                    out.provider = Some(args[i].clone());
                }
            }
            "--config" => {
                i += 1;
                if i < args.len() {
                    out.config = PathBuf::from(args[i].as_str());
                }
            }
            "--model" => {
                i += 1;
                if i < args.len() {
                    out.model = Some(args[i].clone());
                }
            }
            other => add_text(&mut out.prompt, other),
        }
        i += 1;
    }
    out
}

const KNOWN_FLAGS: &[&str] = &[
    "--tools", "--no-tools", "--init", "--help", "--version", "--update", "--full", "--dangerous", "--everything",
    "--fa", "--en", "--provider", "--prov", "--config", "--model",
];

fn add_text(prompt: &mut Option<String>, text: &str) {
    match prompt {
        None => *prompt = Some(text.to_string()),
        Some(p) => {
            p.push(' ');
            p.push_str(text);
        }
    }
}

/* ---------------- slash commands ---------------- */

#[derive(Debug, PartialEq, Eq)]
enum Cmd {
    Exit,
    Help,
    Clear,
    Model(Option<String>),
    Provider(Option<String>),
    Full(Option<String>),
    Key(Option<String>),
    /// /fa (Persian/RTL on) or /en (English on).
    Lang(bool),
    Unknown(String),
    /// A plain user message (no leading slash).
    Plain,
}

fn parse_slash(line: &str) -> Cmd {
    let t = line.trim();
    if !t.starts_with('/') {
        return Cmd::Plain;
    }
    let mut parts = t[1..].splitn(2, char::is_whitespace);
    let name = parts.next().unwrap_or("").to_ascii_lowercase();
    let rest = parts.next().unwrap_or("").trim().to_string();
    let arg = if rest.is_empty() { None } else { Some(rest) };
    match name.as_str() {
        "exit" | "quit" | "q" => Cmd::Exit,
        "help" | "?" => Cmd::Help,
        "clear" | "reset" => Cmd::Clear,
        "model" => Cmd::Model(arg),
        "provider" | "prov" | "api" => Cmd::Provider(arg),
        "full" | "dangerous" => Cmd::Full(arg),
        "key" => Cmd::Key(arg),
        "fa" => Cmd::Lang(true),
        "en" => Cmd::Lang(false),
        other => Cmd::Unknown(other.to_string()),
    }
}

fn home() -> PathBuf {
    std::env::var("USERPROFILE")
        .or_else(|_| std::env::var("HOME"))
        .map(PathBuf::from)
        .unwrap_or_else(|_| PathBuf::from("."))
}

/// Windows double-click users need the console to stay open while they read
/// the error — wait for a keypress before the process (and its window) dies.
fn pause_if_tty() {
    if std::io::stderr().is_terminal() || std::io::stdout().is_terminal() {
        eprint!("\nPress Enter to exit...");
        let _ = std::io::stderr().flush();
        let mut b = [0u8; 1];
        let _ = std::io::stdin().read(&mut b);
    }
}

/// Error exit that never flashes the window closed.
fn fail(code: i32) -> ! {
    atria_core::code::stop_all_processes();
    pause_if_tty();
    std::process::exit(code);
}

/* ---------------- colors ---------------- */

static COLORS: std::sync::OnceLock<bool> = std::sync::OnceLock::new();

fn colors_on() -> bool {
    *COLORS.get().unwrap_or(&false)
}

fn colors_enabled_now() -> bool {
    std::env::var_os("NO_COLOR").is_none()
        && (std::io::stderr().is_terminal() || std::io::stdout().is_terminal())
}

fn paint(s: &str, code: &str, on: bool) -> String {
    if on {
        format!("\x1b[{code}m{s}\x1b[0m")
    } else {
        s.to_string()
    }
}

fn c(s: &str, code: &str) -> String {
    paint(s, code, colors_on())
}

#[cfg(windows)]
fn enable_windows_vt() {
    use windows_sys::Win32::System::Console::{
        GetConsoleMode, GetStdHandle, SetConsoleMode, ENABLE_VIRTUAL_TERMINAL_PROCESSING,
        STD_ERROR_HANDLE, STD_OUTPUT_HANDLE,
    };
    unsafe {
        for handle in [GetStdHandle(STD_OUTPUT_HANDLE), GetStdHandle(STD_ERROR_HANDLE)] {
            if !handle.is_null() && handle as isize != -1 {
                let mut mode = 0u32;
                if GetConsoleMode(handle, &mut mode) != 0 {
                    let _ = SetConsoleMode(handle, mode | ENABLE_VIRTUAL_TERMINAL_PROCESSING);
                }
            }
        }
    }
}

#[cfg(not(windows))]
fn enable_windows_vt() {}

/* ---------------- provider catalog ---------------- */

/// (friendly name, ApiKind string, default base_url, human note)
fn provider_catalog() -> Vec<(&'static str, &'static str, &'static str, &'static str)> {
    vec![
        ("openai", "openai", "https://api.openai.com/v1",
         "OpenAI, or any OpenAI-compatible endpoint"),
        ("anthropic", "anthropic", "https://api.anthropic.com",
         "Claude — Anthropic Messages API"),
        ("deepseek", "openai", "https://api.deepseek.com/v1",
         "DeepSeek API (OpenAI-compatible)"),
        ("groq", "openai", "https://api.groq.com/openai/v1", "Groq"),
        ("openrouter", "openai", "https://openrouter.ai/api/v1",
         "OpenRouter — hundreds of models, one key"),
        ("gemini", "openai", "https://generativelanguage.googleapis.com/v1beta/openai",
         "Google Gemini (OpenAI-compat endpoint)"),
        ("ollama", "openai", "http://localhost:11434/v1",
         "Ollama — local models, no API key needed"),
        ("deepseekweb", "deepseekweb", "https://chat.deepseek.com",
         "DeepSeek web — key = signed-in userToken from the browser"),
    ]
}

fn provider_names() -> String {
    provider_catalog()
        .iter()
        .map(|(n, _, _, _)| *n)
        .collect::<Vec<_>>()
        .join(", ")
}

/// Friendly name (or alias) -> (canonical name, kind, default base_url).
fn resolve_provider(name: &str) -> Option<(&'static str, &'static str, &'static str)> {
    let n = name.trim().to_ascii_lowercase();
    if n.is_empty() {
        return None;
    }
    let aliases: [(&str, &str); 12] = [
        ("oai", "openai"), ("chatgpt", "openai"), ("openai-compat", "openai"),
        ("claude", "anthropic"), ("ds", "deepseek"), ("google", "gemini"),
        ("gem", "gemini"), ("open-router", "openrouter"), ("local", "ollama"),
        ("dsweb", "deepseekweb"), ("deepseek-web", "deepseekweb"),
        ("web", "deepseekweb"),
    ];
    let canon = aliases.iter().find(|(a, _)| *a == n).map(|(_, c)| *c).unwrap_or(&n);
    provider_catalog()
        .iter()
        .find(|(nm, _, _, _)| *nm == canon)
        .map(|(nm, kind, url, _)| (*nm, *kind, *url))
}

/// Servers on this computer (Ollama, LM Studio) answer without a key.
fn is_local_server(base_url: &str) -> bool {
    let rest = base_url.trim().split_once("://").map(|(_, r)| r).unwrap_or("");
    let host = if rest.starts_with('[') { rest.split(']').next().unwrap_or("") } else { rest.split(['/', ':']).next().unwrap_or("") };
    matches!(host.to_ascii_lowercase().as_str(), "localhost" | "127.0.0.1" | "0.0.0.0" | "[::1")
}

/* ---------------- config ---------------- */

fn default_cfg_path() -> PathBuf {
    home().join(".atria").join("cli.json")
}

fn load_config(path: &Path) -> Result<CliConfig, String> {
    let raw = std::fs::read_to_string(path).map_err(|e| format!("cannot read config {path:?}: {e}"))?;
    // Some Windows editors put a mark at the start of the file.
    let cfg: CliConfig = serde_json::from_str(raw.trim_start_matches('\u{feff}')).map_err(|e| format!("invalid config file: {e}"))?;
    if cfg.base_url.trim().is_empty() || cfg.model.trim().is_empty() {
        return Err("config needs non-empty \"base_url\" and \"model\"".into());
    }
    Ok(cfg)
}

fn write_starter(path: &Path) {
    if path.exists() {
        eprintln!("{} {}", tx!("this config file already exists and was left as it is:", "این فایل تنظیمات از قبل هست و دست نخورد:"), path.display());
        return;
    }
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    let starter = serde_json::json!({
        "base_url": "https://api.openai.com/v1",
        "model": "gpt-4o-mini",
        "kind": "openai",
        "fa": false
    });
    if let Err(e) = std::fs::write(path, serde_json::to_string_pretty(&starter).unwrap()) {
        eprintln!("{} {e}", tx!("failed to write config file:", "نوشتن فایل تنظیمات ناموفق بود:"));
        std::process::exit(2);
    }
    eprintln!("{} {}", tx!("config written:", "تنظیمات نوشته شد:"), path.display());
    eprintln!("{}", tx!("edit it to point at your provider, then set ATRIA_API_KEY and run atria-cli",
        "آن را برای ارائه‌دهندهٔ خود ویرایش کن، سپس ATRIA_API_KEY را تنظیم کن و atria-cli را اجرا کن"));
}

/* ---------------- session ---------------- */

fn system_prompt(full: bool, tools: bool) -> String {
    let base = "You are Atria, a terminal agent embedded in the user's command line. \
Be concise and terminal-friendly: short answers, plain text over heavy markdown, \
fenced code blocks only when needed. Match the user's language.";
    if !tools {
        // Told about tools it does not have, a model writes made-up calls as text.
        base.to_string() + " You have no tools here: answer from what you know and from the text you are given."
    } else if full {
        base.to_string()
            + " You have full Claude-Code-style powers in the current working directory: \
file tools (any path), terminal (run_command, run_code — PowerShell/Python/Node/sh) and \
computer tools (system state, opening apps and documents, clipboard, screenshots; on Windows also \
windows and Settings pages). Use them proactively when asked; \
every action is logged for the user."
    } else {
        base.to_string()
            + " Use the built-in tools (web search, workspace files) when they help. \
A file change is shown to the user, who accepts or rejects it after your answer. \
Shell execution and computer control are available in the desktop app and in `atria-cli --full`, not here."
    }
}

struct Session {
    base_url: String,
    model: String,
    kind: String,
    api_key: String,
    tools: bool,
    full: bool,
}

/// Where a key belongs: scheme, host and port of an address.
fn site(base_url: &str) -> String {
    let url = base_url.trim();
    let from = url.find("://").map_or(0, |at| at + 3);
    let end = url[from..].find('/').map_or(url.len(), |at| from + at);
    url[..end].to_ascii_lowercase()
}

impl Session {
    /// Another provider gets its own key, never the one of the provider before it.
    fn move_to(&mut self, base_url: &str, keys: &mut std::collections::HashMap<String, String>) {
        let (old, new) = (site(&self.base_url), site(base_url));
        if old != new {
            let left = std::mem::replace(&mut self.api_key, keys.get(&new).cloned().unwrap_or_default());
            keys.insert(old, left);
        }
        self.base_url = base_url.to_string();
    }

    fn needs_key(&self) -> bool {
        self.api_key.trim().is_empty() && !is_local_server(&self.base_url)
    }

    fn cwd_string() -> String {
        std::env::current_dir()
            .map(|p| p.to_string_lossy().to_string())
            .unwrap_or_default()
    }

    fn client(&self) -> atria_core::ClientConfig {
        let home = home();
        let cwd = if self.full { Self::cwd_string() } else { String::new() };
        atria_core::ClientConfig {
            api_key: self.api_key.clone(),
            base_url: self.base_url.clone(),
            model: self.model.clone(),
            max_tokens: 8192,
            temperature: 0.4,
            system: system_prompt(self.full, self.tools),
            stream: true,
            tools: self.tools,
            tool_use_enabled: false,
            kind: atria_core::ApiKind::parse(&self.kind),
            file_tools: self.tools,
            workspace: home.join(".atria").join("workspace").to_string_lossy().to_string(),
            app_data: home.join(".atria").to_string_lossy().to_string(),
            web_tools: self.tools,
            github_tools: false,
            github_token: String::new(),
            autonomous_mode: false,
            full_access_mode: self.full,
            full_access_profile: self.full,
            full_access_system: self.full,
            computer_tools: self.full,
            terminal_tools: self.full,
            project_root: cwd,
            code_access: Default::default(),
            codex_mode: false, // CLI exposes its own `--full` trust tier; Codex mode is the desktop UI section
            downloads_root: String::new(),
            reasoning: Default::default(),
            web_thinking: false,
            web_search: false,
            web_session: String::new(),
            web_session_out: None,
            mcp_servers: Vec::new(),
        }
    }
}

fn truncate_chars(s: &str, n: usize) -> String {
    if s.chars().count() <= n {
        return s.to_string();
    }
    let v: String = s.chars().take(n).collect();
    v + "…"
}

fn first_line(s: &str) -> String {
    s.lines().next().map(str::to_string).unwrap_or_default()
}

/// Claude-Code style detail for a tool call, keyed by the (English) tool name.
fn tool_detail(name: &str, input: &Value) -> String {
    match name {
        "run_command" | "start_process" => input
            .get("command")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .to_string(),
        "run_code" => {
            let lang = input.get("lang").and_then(Value::as_str).unwrap_or("code");
            let code = input.get("code").and_then(Value::as_str).unwrap_or("");
            format!("{lang}: {}", first_line(code))
        }
        "web_search" | "search_web" | "search_files" | "recall" => input
            .get("query")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string(),
        "open_url" | "open_web_page" | "download_web_file" => input
            .get("url")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string(),
        "find_files" => input.get("pattern").and_then(Value::as_str).unwrap_or("").to_string(),
        "process_output" | "stop_process" => input.get("id").and_then(Value::as_str).unwrap_or("").to_string(),
        "multi_search" => input
            .get("queries")
            .and_then(Value::as_array)
            .map(|q| q.iter().filter_map(Value::as_str).collect::<Vec<_>>().join(" | "))
            .unwrap_or_default(),
        "list_files" | "read_file" | "write_file" | "edit_file" | "extract_text" | "git_changes" | "open_path" => input
            .get("path")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string(),
        "open_windows_settings" => input
            .get("area")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string(),
        "open_app" => input.get("name").and_then(Value::as_str).unwrap_or("").to_string(),
        "list_apps" => input.get("search").and_then(Value::as_str).unwrap_or("").to_string(),
        "clipboard" | "window_action" | "media_control" => input.get("action").and_then(Value::as_str).unwrap_or("").to_string(),
        "system_info" | "list_windows" | "screenshot" => String::new(),
        "remember" => input
            .get("title")
            .or_else(|| input.get("content"))
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string(),
        _ => first_line(&input.to_string()),
    }
}

/// One-line summary of a tool result.
fn tool_end_summary(name: &str, output: &str) -> String {
    if output.contains("[ATRIA_PENDING_") {
        return tx!("prepared — you decide after the answer", "آماده شد — بعد از پاسخ تصمیم با توست").to_string();
    }
    if name == "run_command" || name == "run_code" {
        if let Some((_, after_code)) = output.split_once("Exit code: ") {
            let exit: String = after_code
                .chars()
                .take_while(|ch| ch.is_ascii_digit() || *ch == '-')
                .collect();
            if let Some((_, out_part)) = after_code.split_once("Output:\n") {
                let fl = truncate_chars(&first_line(out_part).trim(), 120);
                if fl.is_empty() {
                    return format!("exit {exit}");
                }
                return format!("exit {exit} · {fl}");
            }
        }
    }
    first_line(output)
}

/// Set while an answer is being written: then Ctrl+C stops only the answer.
static TURN_RUNS: AtomicBool = AtomicBool::new(false);
struct TurnEnds;
impl Drop for TurnEnds {
    fn drop(&mut self) {
        TURN_RUNS.store(false, Ordering::SeqCst);
    }
}

/// Something the model prepared outside FULL mode; it happens only when the
/// user agrees.
#[derive(Debug, PartialEq, Eq)]
enum Staged {
    Edit { id: String, path: String, diff: String },
    Url { id: String, url: String },
}

impl Staged {
    fn of(output: &str, path: &str) -> Option<Self> {
        let after = |mark: &str| output.split_once(mark).and_then(|(_, rest)| rest.split_once(']'));
        if let Some((id, rest)) = after("[ATRIA_PENDING_EDIT:") {
            let diff = rest.trim_start().lines().filter(|l| !l.starts_with("[ATRIA_")).collect::<Vec<_>>().join("\n");
            return Some(Self::Edit { id: id.to_string(), path: path.to_string(), diff });
        }
        let (id, rest) = after("[ATRIA_PENDING_URL:")?;
        let url = rest.split_whitespace().find(|w| w.starts_with("http"))?;
        Some(Self::Url { id: id.to_string(), url: url.to_string() })
    }

    /// Show it, ask, and do it. The result tells the model what happened.
    fn settle(self, ask: &mut dyn FnMut(&str) -> bool) -> String {
        let data = home().join(".atria");
        let (what, yes) = match &self {
            Self::Edit { path, diff, .. } => {
                eprintln!("\n  {}", c(path, "1"));
                for line in diff.lines().take(200) {
                    let color = match line.as_bytes().first() {
                        Some(b'+') => "32",
                        Some(b'-') => "31",
                        _ => "90",
                    };
                    eprintln!("  {}", c(line, color));
                }
                let hidden = diff.lines().count().saturating_sub(200);
                if hidden > 0 {
                    eprintln!("  … {hidden} {}", tx!("more lines", "خط دیگر"));
                }
                (format!("write {path}"), ask(tx!("apply this change?", "این تغییر اعمال شود؟")))
            }
            Self::Url { url, .. } => (url.clone(), ask(&format!("{} {url}", tx!("open in the browser?", "در مرورگر باز شود؟")))),
        };
        if !yes {
            let _ = match &self {
                Self::Edit { id, .. } => atria_core::tools::reject_pending_edit(id, &data),
                Self::Url { id, .. } => atria_core::web::reject_pending_url(id, &data),
            };
            return format!("- rejected by the user, not done: {what}");
        }
        let done = match &self {
            Self::Edit { id, .. } => atria_core::tools::apply_pending_edit(id, &data),
            Self::Url { id, .. } => atria_core::web::open_pending_url(id, &data),
        };
        match done {
            Ok(_) => {
                eprintln!("  {} {}", c("✓", "32"), tx!("done", "انجام شد"));
                format!("- approved by the user and done: {what}")
            }
            Err(e) => {
                eprintln!("  {} {e}", c("✗", "31"));
                format!("- approved, but it failed: {what}: {e}")
            }
        }
    }
}

/// Run one agent turn. Streams text to stdout, tool activity to stderr, and
/// shows a "thinking" bar until the first output arrives.
/// On Ctrl+C during generation the turn is cancelled and the user message
/// stays in history (the model saw it); on error the caller drops it.
fn run_turn(
    rt: &tokio::runtime::Runtime,
    s: &Session,
    history: &mut Vec<atria_core::Message>,
    staged: &mut Vec<Staged>,
) -> Result<bool, String> {
    TURN_RUNS.store(true, Ordering::SeqCst);
    let _done = TurnEnds;
    let stop = Arc::new(AtomicBool::new(false));
    let mem_path = home().join(".atria").join("memory.json");
    let client = s.client();
    // Without the desktop app nothing else creates it, and the file tools need it.
    let _ = std::fs::create_dir_all(&client.workspace);
    let messages = history.clone();
    let started = std::time::Instant::now();
    let result = rt.block_on(async {
        let stop_flag = Arc::clone(&stop);
        let stop_task = tokio::spawn(async move {
            let _ = tokio::signal::ctrl_c().await;
            stop_flag.store(true, Ordering::SeqCst);
            atria_core::tools::stop_running_commands();
        });
        // Thinking bar: a magenta "✻ thinking… N.Ns" line that refreshes while
        // the model is silent and clears itself on the first real output.
        // One lock for both, so that the bar never lands on the answer.
        let first_output = Arc::new(std::sync::Mutex::new(false));
        let spinner = {
            let first = Arc::clone(&first_output);
            let colors = colors_on();
            tokio::spawn(async move {
                if !std::io::stderr().is_terminal() {
                    return; // a log file has no use for a progress line
                }
                let mut iv = tokio::time::interval(std::time::Duration::from_millis(250));
                loop {
                    iv.tick().await;
                    let begun = first.lock().unwrap_or_else(|e| e.into_inner());
                    if *begun {
                        break;
                    }
                    let secs = started.elapsed().as_secs_f64();
                    eprint!(
                        "\r\x1b[2K  {} {} {} {}",
                        paint("✻", "35;1", colors),
                        paint(if fa() { "فکر کردن" } else { "thinking" }, "35", colors),
                        paint("…", "35", colors),
                        paint(&format!("{secs:.1}s"), "90", colors)
                    );
                    let _ = std::io::stderr().flush();
                }
            })
        };
        let mut mem = atria_core::MemoryStore::open(&mem_path);
        // eol tracks whether the stream is currently at a line boundary so
        // tool lines never overwrite half-printed model text.
        let eol = Arc::new(AtomicBool::new(true));
        let mut working_on = String::new();
        let res = atria_core::run_agent(&client, messages, &mut mem, Arc::clone(&stop), |ev| {
            // Only what is printed ends the thinking bar: while the model
            // thinks silently, the bar shows that something happens.
            let printed = match &ev {
                atria_core::AgentEvent::ToolStart { .. } | atria_core::AgentEvent::ToolEnd { .. } => true,
                atria_core::AgentEvent::Stream(atria_core::StreamEvent::Text(delta)) => !delta.is_empty(),
                atria_core::AgentEvent::Retry { .. } => true,
                _ => false,
            };
            if !printed {
                return;
            }
            if !std::mem::replace(&mut *first_output.lock().unwrap_or_else(|e| e.into_inner()), true) && std::io::stderr().is_terminal() {
                eprint!("\r\x1b[2K"); // clear the thinking bar line
            }
            match ev {
                atria_core::AgentEvent::ToolStart { name, input, .. } => {
                    if !eol.load(Ordering::Relaxed) {
                        eprint!("\n");
                    }
                    eol.store(true, Ordering::Relaxed);
                    working_on = tool_detail(&name, &input);
                    let detail = truncate_chars(&working_on, 160);
                    if name == "run_command" {
                        eprintln!("  {} $ {detail}", c("⚙", "90"));
                    } else {
                        eprintln!("  {} {} {}", c("⚙", "90"), c(&name, "36"), detail);
                    }
                    let _ = std::io::stderr().flush();
                }
                atria_core::AgentEvent::Retry { attempt, message } => {
                    if !eol.swap(true, Ordering::Relaxed) {
                        eprintln!();
                    }
                    eprintln!("  {} {} {attempt}: {}", c("↻", "33"), tx!("trying again,", "تلاش دوباره،"), truncate_chars(&first_line(&message), 160));
                }
                atria_core::AgentEvent::ToolEnd { name, ok, output, .. } => {
                    staged.extend(Staged::of(&output, &working_on));
                    if !eol.load(Ordering::Relaxed) {
                        eprint!("\n");
                    }
                    eol.store(true, Ordering::Relaxed);
                    let mark = if ok { c("✓", "32") } else { c("✗", "31") };
                    eprintln!("  {mark} {} {}", c(&name, "36"), truncate_chars(&tool_end_summary(&name, &output), 140));
                    let _ = std::io::stderr().flush();
                }
                atria_core::AgentEvent::Stream(atria_core::StreamEvent::Text(delta)) => {
                    eol.store(delta.ends_with('\n'), Ordering::Relaxed);
                    print!("{delta}");
                    let _ = std::io::stdout().flush();
                }
                _ => {}
            }
        })
        .await;
        stop_task.abort();
        spinner.abort();
        let mut begun = first_output.lock().unwrap_or_else(|e| e.into_inner());
        if !std::mem::replace(&mut *begun, true) && std::io::stderr().is_terminal() {
            eprint!("\r\x1b[2K"); // an error came first; it gets the line for itself
        }
        drop(begun);
        res
    });
    let elapsed = started.elapsed().as_secs_f64();
    let cancelled = stop.load(Ordering::SeqCst);
    match result {
        Ok(out) => {
            println!();
            if fa() {
                eprintln!(
                    "  {} {} {} {} {} {}{}{}",
                    c("·", "90"),
                    out.rounds,
                    c(&rtl("دور"), "90"),
                    c(&format!("{elapsed:.1}s"), "90"),
                    c("·", "90"),
                    c(
                        &rtl(&format!("{} توکن ورود / {} خروج", out.input_tokens, out.output_tokens)),
                        "90"
                    ),
                    if cancelled { c(&rtl(" (لغو شد)"), "33") } else { String::new() },
                    ""
                );
            } else {
                eprintln!(
                    "  {} {} {} {} {} {}{}{}",
                    c("·", "90"),
                    out.rounds,
                    if out.rounds == 1 { c("round", "90") } else { c("rounds", "90") },
                    c(&format!("{elapsed:.1}s"), "90"),
                    c("·", "90"),
                    c(
                        &format!("{} in / {} out tokens", out.input_tokens, out.output_tokens),
                        "90"
                    ),
                    if cancelled { c(" (cancelled)", "33") } else { String::new() },
                    ""
                );
            }
            history.extend(out.new_messages);
            Ok(cancelled)
        }
        Err(atria_core::CoreError::Stopped) => {
            println!();
            eprintln!("  {}", c(tx!("(cancelled)", "(لغو شد)"), "33"));
            Ok(true)
        }
        Err(e) => Err(format!("{e}")),
    }
}

/* ---------------- self update ---------------- */

const REPO: &str = "Manixpcshot/atria-ai";

fn sha256_hex(data: &[u8]) -> String {
    use sha2::{Digest, Sha256};
    let mut h = Sha256::new();
    h.update(data);
    format!("{:x}", h.finalize())
}

fn sums_hash_of(data: &str, file: &str) -> Option<String> {
    data.lines().find_map(|l| {
        let mut parts = l.split_whitespace();
        let (hash, name) = (parts.next()?, parts.next()?);
        if name == file {
            Some(hash.to_ascii_lowercase())
        } else {
            None
        }
    })
}

/// Fetch the release's SHA256SUMS.txt. Returns (release tag, sums text).
fn fetch_latest_sums(rt: &tokio::runtime::Runtime) -> Result<(String, String), String> {
    let rel_bytes = rt
        .block_on(atria_core::http_get_bytes(
            &format!("https://api.github.com/repos/{REPO}/releases/latest"),
            10,
        ))
        .map_err(|e| e.to_string())?;
    let rel: Value =
        serde_json::from_slice(&rel_bytes).map_err(|e| format!("bad release json: {e}"))?;
    let tag = rel
        .get("tag_name")
        .and_then(Value::as_str)
        .ok_or("release has no tag")?
        .to_string();
    let sums_url = rel
        .pointer("/assets")
        .and_then(Value::as_array)
        .and_then(|a| {
            a.iter()
                .find(|a| a.get("name").and_then(Value::as_str) == Some("SHA256SUMS.txt"))
                .and_then(|a| a.get("browser_download_url").and_then(Value::as_str))
        })
        .ok_or("release has no SHA256SUMS.txt")?
        .to_string();
    let sums_bytes = rt
        .block_on(atria_core::http_get_bytes(&sums_url, 30))
        .map_err(|e| e.to_string())?;
    let sums = String::from_utf8_lossy(&sums_bytes).to_string();
    Ok((tag, sums))
}

/// The release asset name of the atria-cli binary for THIS platform.
/// None = no published asset for this platform (auto-update unavailable).
fn cli_asset_name() -> Option<&'static str> {
    #[cfg(target_os = "windows")]
    {
        Some("atria-cli.exe")
    }
    #[cfg(target_os = "macos")]
    {
        Some("atria-cli")
    }
    #[cfg(all(target_os = "linux", target_arch = "x86_64"))]
    {
        Some("atria-cli-linux-x86_64")
    }
    #[cfg(not(any(target_os = "windows", target_os = "macos", all(target_os = "linux", target_arch = "x86_64"))))]
    {
        None
    }
}

/// Some((release tag, published hash)) when the published binary differs from
/// ours; Ok(None) when we are up to date.
fn update_available(rt: &tokio::runtime::Runtime) -> Result<Option<(String, String)>, String> {
    let asset = cli_asset_name().ok_or(
        "auto-update has no published binary for this platform — download it from the release page instead",
    )?;
    let sums_path = home().join(".atria").join(".cli_update_check");
    let fresh = std::fs::read_to_string(&sums_path)
        .ok()
        .filter(|_| {
            std::fs::metadata(&sums_path)
                .and_then(|m| m.modified())
                .ok()
                .and_then(|t| t.elapsed().ok())
                .map(|d| d.as_secs() < 6 * 3600)
                .unwrap_or(false)
        });
    let (tag, sums) = match fresh {
        Some(text) => ("latest".to_string(), text),
        None => {
            let (tag, sums) = fetch_latest_sums(rt)?;
            let _ = std::fs::create_dir_all(sums_path.parent().unwrap_or(Path::new(".")));
            let _ = std::fs::write(&sums_path, &sums);
            (tag, sums)
        }
    };
    let want = sums_hash_of(&sums, asset)
        .ok_or_else(|| format!("no {asset} line in SHA256SUMS.txt"))?;
    let cur_path = std::env::current_exe().map_err(|e| e.to_string())?;
    let cur = std::fs::read(&cur_path).map_err(|e| format!("cannot read current exe: {e}"))?;
    if sha256_hex(&cur) == want {
        Ok(None)
    } else {
        Ok(Some((tag, want)))
    }
}

/// Where the old program goes; Windows cannot delete it while it runs.
fn old_program(cur: &Path) -> PathBuf {
    cur.with_extension("old")
}

/// Put the new program in the place of the running one. A running program may
/// be renamed, also on Windows; every failure leaves the old one in place.
fn replace_program(cur: &Path, bytes: &[u8]) -> Result<(), String> {
    let fresh = cur.with_extension("new");
    let ready = std::fs::write(&fresh, bytes).and_then(|()| {
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&fresh, std::fs::Permissions::from_mode(0o755))?;
        }
        Ok(())
    });
    let old = old_program(cur);
    let _ = std::fs::remove_file(&old);
    let moved = ready.and_then(|()| std::fs::rename(cur, &old)).and_then(|()| {
        std::fs::rename(&fresh, cur).inspect_err(|_| {
            let _ = std::fs::rename(&old, cur);
        })
    });
    if let Err(e) = moved {
        let _ = std::fs::remove_file(&fresh);
        return Err(e.to_string());
    }
    #[cfg(not(windows))]
    let _ = std::fs::remove_file(&old);
    Ok(())
}

fn run_update(rt: &tokio::runtime::Runtime) -> ! {
    // The saved checksums may belong to the release before this one, and the
    // download would then look tampered with.
    let _ = std::fs::remove_file(home().join(".atria").join(".cli_update_check"));
    eprintln!("{}", tx!("checking for updates...", "در حال بررسی به‌روزرسانی..."));
    let want = match update_available(rt) {
        Ok(Some((_tag, w))) => w,
        Ok(None) => {
            eprintln!("{} {}", c("✓", "32"), tx!("atria-cli is up to date.", "atria-cli به‌روز است."));
            std::process::exit(0);
        }
        Err(e) => {
            eprintln!("{} {e}", c("✗", "31"));
            fail(1);
        }
    };
    let asset = match cli_asset_name() {
        Some(a) => a,
        None => {
            eprintln!(
                "{} {}",
                c("✗", "31"),
                tx!(
                    "auto-update has no published binary for this platform — download it from the release page instead.",
                    "برای این پلتفرم باینری منتشرشده‌ای برای به‌روزرسانی خودکار نیست — از صفحهٔ release دانلودش کن."
                )
            );
            fail(1);
        }
    };
    let exe_url = format!(
        "https://github.com/{REPO}/releases/latest/download/{asset}"
    );
    eprintln!("{} {}", tx!("downloading", "در حال دانلود"), c(&exe_url, "90"));
    let bytes = rt
        .block_on(atria_core::http_get_bytes(&exe_url, 900))
        .map_err(|e| e.to_string())
        .unwrap_or_else(|e| {
            eprintln!("{} {e}", c("✗", "31"));
            fail(1);
        });
    if sha256_hex(&bytes) != want {
        eprintln!("{} {}", c("✗", "31"), tx!("SHA-256 mismatch — refusing to replace the binary.", "همخوانی SHA-256 نبود — فایل جایگزین نمی‌شود."));
        fail(1);
    }
    let cur = match std::env::current_exe() {
        Ok(p) => p,
        Err(e) => {
            eprintln!("{} {}", c("✗", "31"), tx!(format!("cannot locate current exe: {e}"), format!("پیداکردن فایل فعلی نشد: {e}")));
            fail(1);
        }
    };
    match replace_program(&cur, &bytes) {
        Ok(()) => eprintln!("{} {}", c("✓", "32"), tx!("updated. Run atria-cli again.", "به‌روزرسانی شد. atria-cli را دوباره اجرا کن.")),
        Err(e) => {
            eprintln!("{} {}", c("✗", "31"), tx!(format!("cannot replace {}: {e}", cur.display()), format!("جایگزینی {} ممکن نشد: {e}", cur.display())));
            fail(1);
        }
    }
    std::process::exit(0);
}


/* ---------------- output ---------------- */

fn print_banner(s: &Session, cfg_path: &Path) {
    let date = chrono::Local::now().format("%Y-%m-%d %H:%M");
    if fa() {
        println!("{}  v{}", c(&rtl("آتریا — ایجنت ترمینالی"), "1"), env!("CARGO_PKG_VERSION"));
        println!("{} {}  ({})", c(&rtl("ارائه‌دهنده:"), "90"), s.kind, c(&s.base_url, "90"));
        println!("{} {}", c(&rtl("مدل:"), "90"), s.model);
        if s.full {
            println!(
                "{} {} — {}",
                c(&rtl("حالت:"), "90"),
                c("FULL", "33;1"),
                rtl(&format!("ترمینال، کنترل رایانه، فایل‌های {}", Session::cwd_string()))
            );
        } else {
            println!("{} {}", c(&rtl("حالت:"), "90"), rtl("استاندارد (جست‌وجوی وب + فایل‌های workspace)"));
        }
        println!("{} {}", c(&rtl("تنظیمات:"), "90"), cfg_path.display());
        println!(
            "{} {}  {}  {}: {}",
            c(&rtl("تاریخ:"), "90"),
            date,
            c("·", "90"),
            rtl("ابزار"),
            if s.tools { rtl("روشن") } else { rtl("خاموش") }
        );
        println!("{}", rtl("دستورات: /help  ·  خروج: /exit یا Ctrl+D  ·  زبان انگلیسی: /en"));
        println!();
        if s.full {
            eprintln!(
                "{} {}",
                c("⚠", "33;1"),
                rtl("حالت FULL: دستورات بلافاصله اجرا و در همین گفتگو ثبت می‌شوند. ارتقاء به admin نیست. /full off برای بازگشت.")
            );
        }
        return;
    }
    println!("{}  v{}", c("Atria — terminal agent", "1"), env!("CARGO_PKG_VERSION"));
    println!("{} {}  ({})", c("provider:", "90"), s.kind, c(&s.base_url, "90"));
    println!("{} {}", c("model:", "90"), s.model);
    if s.full {
        println!(
            "{} {} — terminal, computer control, files in {}",
            c("mode:", "90"),
            c("FULL", "33;1"),
            c(&Session::cwd_string(), "33")
        );
    } else {
        println!("{} {} (web search + workspace files)", c("mode:", "90"), c("standard", "90"));
    }
    println!("{} {}", c("config:", "90"), cfg_path.display());
    println!(
        "{} {}  {}  tools: {}",
        c("date:", "90"),
        date,
        c("·", "90"),
        if s.tools { "on" } else { "off" }
    );
    println!("type /help for commands {} /exit or Ctrl+D to quit", c("·", "90"));
    println!();
    if s.full {
        eprintln!(
            "{} FULL mode: commands run immediately and are logged in this chat. No admin escalation. /full off to back out.",
            c("⚠", "33;1")
        );
    }
}

fn print_help() {
    if fa() {
        print_help_fa();
    } else {
        print_help_en();
    }
}

fn print_help_en() {
    println!(
        "atria-cli — Atria terminal agent

Usage:
  atria-cli                        start an interactive session
  atria-cli \"prompt\"               single turn, then exit
  echo \"text\" | atria-cli          single turn from stdin
  cat log | atria-cli \"why?\"       a question about piped text
  atria-cli -- --text              everything after -- is the prompt
  atria-cli --init                 write a starter ~/.atria/cli.json
  atria-cli --config PATH          alternate config file
  atria-cli --model NAME           override the configured model
  atria-cli --provider NAME        openai|anthropic|deepseek|groq|openrouter|gemini|ollama|deepseekweb
  atria-cli --full                 Claude-Code style: terminal + computer + files in the current dir
  atria-cli --update               self-update from the latest release (SHA-256 verified)
  atria-cli --fa | --en            Persian (right-to-left) or English interface (default)
  atria-cli --tools | --no-tools   force the tool loop on/off
  atria-cli --version              print version and build time

Session commands:
  /help                 this help
  /clear                clear the conversation (long-term memory is kept)
  /model [NAME]         show or change the model (no arg = list models from the provider)
  /provider [NAME] [URL]  show or switch provider (session only); an optional
                          custom base_url can follow the name
  /full [on|off]        FULL mode: terminal + computer control + files in the
                        current directory (same Atria Full Access rules:
                        every command logged, no admin escalation)
  /fa | /en             interface language: Persian or English
  /key [VALUE]          show key status or set the key (session only)
  /exit                 quit (Ctrl+D also works)

Config (~/.atria/cli.json):
  {{ \"base_url\": \"...\", \"model\": \"...\", \"kind\": \"openai|anthropic|deepseekweb\" }}

The API key comes from the ATRIA_API_KEY environment variable and is never
written to disk. Switching with /provider keeps every key with its own provider.
Without --full a file change is shown first and applied only if you answer y;
a single turn has no tools unless you pass --tools or --full. In standard mode, file tools are scoped to
~/.atria/workspace; with --full they work in the current directory, like
Claude Code. Self-update replaces only the atria-cli binary after a SHA-256 check."
    );
}

fn print_help_fa() {
    println!("{}\n{}\n{}\n{}\n{}\n{}\n{}\n{}\n{}\n{}\n{}\n{}\n{}\n{}\n{}\n{}\n{}",
        rtl("atria-cli — ایجنت ترمینالی آتریا"),
        rtl("استفاده:"),
        rtl("  atria-cli                        شروع جلسهٔ تعاملی"),
        rtl("  atria-cli \"prompt\"               یک گفتگو، سپس خروج"),
        rtl("  echo \"متن\" | atria-cli          یک گفتگو از stdin"),
        rtl("  cat log | atria-cli \"چرا؟\"       پرسش دربارهٔ متن واردشده"),
        rtl("  atria-cli -- --text              هرچه بعد از -- بیاید متن پرسش است"),
        rtl("  atria-cli --init                 نوشتن ~/.atria/cli.json نمونه"),
        rtl("  atria-cli --config PATH          فایل تنظیمات جایگزین"),
        rtl("  atria-cli --model NAME           تغییر مدل بدون تغییر فایل"),
        rtl("  atria-cli --provider NAME        openai|anthropic|deepseek|groq|openrouter|gemini|ollama|deepseekweb"),
        rtl("  atria-cli --full                 مثل Claude Code: ترمینال + رایانه + فایل‌های دایرکتوری فعلی"),
        rtl("  atria-cli --update               خودبه‌روزرسانی از آخرین نسخه (مدرک‌شده با SHA-256)"),
        rtl("  atria-cli --fa | --en            رابط فارسی/راست‌به‌چپ | انگلیسی (پیش‌فرض)"),
        rtl("  atria-cli --tools | --no-tools   اجبار روشن/خاموش بودن حلقهٔ ابزار"),
        rtl("  atria-cli --version              نمایش نسخه و زمان ساخت"),
        "",
    );
    println!("{}\n{}\n{}\n{}\n{}\n{}\n{}\n{}\n{}\n{}\n{}",
        rtl("دستورات جلسه:"),
        rtl("  /help                 همین راهنما"),
        rtl("  /clear                پاک کردن گفتگو (حافظهٔ بلندمدت می‌ماند)"),
        rtl("  /model [NAME]         نمایش یا تغییر مدل (بدون آرگومان = فهرست مدل‌ها)"),
        rtl("  /provider [NAME] [URL] نمایش یا تعویض ارائه‌دهنده (فقط این جلسه)"),
        rtl("  /full [on|off]        حالت FULL: ترمینال + کنترل رایانه + فایل‌های دایرکتوری"),
        rtl("                         فعلی (همان قوانین Full Access آتریا: ثبت هر دستور،"),
        rtl("                         بدون ارتقاء به admin)"),
        rtl("  /fa | /en             زبان رابط: فارسی/راست‌به‌چپ | انگلیسی"),
        rtl("  /key [VALUE]          وضعیت کلید یا تنظیم آن (فقط این جلسه)"),
        rtl("  /exit                 خروج (Ctrl+D هم کار می‌کند)"),
    );
    println!("{}\n{}\n{}\n{}\n{}\n{}\n{}",
        rtl("کلید API فقط از متغیر محیطی ATRIA_API_KEY خوانده می‌شود و هرگز در"),
        rtl("دیسک ذخیره نمی‌شود. با /provider کلید هر ارائه‌دهنده پیش خودش می‌ماند."),
        rtl("بدون --full تغییر فایل اول نشان داده می‌شود و فقط با y اعمال می‌شود."),
        rtl("یک گفتگوی تکی بدون --tools یا --full ابزار ندارد. ابزارهای فایل محدود به"),
        rtl("~/.atria/workspace است؛ با --full در دایرکتوری فعلی کار می‌کنند،"),
        rtl("مثل Claude Code. خودبه‌روزرسانی فقط بعد از بررسی SHA-256 فایل"),
        rtl("atria-cli را جایگزین می‌کند."),
    );
}

/* ---------------- main ---------------- */

/// A server the model started must not outlive the session.
struct StopProcesses;

impl Drop for StopProcesses {
    fn drop(&mut self) {
        atria_core::code::stop_all_processes();
    }
}

fn main() {
    let _stop_processes = StopProcesses;
    // A crash must never flash the console window closed either.
    std::panic::set_hook(Box::new(|info| {
        let msg = if let Some(s) = info.payload().downcast_ref::<&str>() {
            s.to_string()
        } else if let Some(s) = info.payload().downcast_ref::<String>() {
            s.clone()
        } else {
            "unknown panic".to_string()
        };
        if fa() {
            eprintln!("\n{} {msg}", rtl("atria-cli با یک خطای غیرمنتظره مواجه شد:"));
            eprintln!("{}", rtl("با RUST_BACKTRACE=1 دوباره اجرا کن و این را به تیم آتریا گزارش بده."));
        } else {
            eprintln!("\natria-cli hit an unexpected error: {msg}");
            eprintln!("Re-run with RUST_BACKTRACE=1 for details, and report this to Atria.");
        }
        pause_if_tty();
    }));

    COLORS.set(colors_enabled_now()).ok();
    if colors_on() {
        enable_windows_vt();
    }

    let raw: Vec<String> = std::env::args().skip(1).collect();
    let args = parse_args(&raw);
    if let Some(b) = args.fa {
        set_fa(b);
    }
    if let Some(flag) = &args.unknown {
        eprintln!("{} {flag} — atria-cli --help", tx!("unknown option:", "گزینهٔ ناشناخته:"));
        std::process::exit(2);
    }
    if let Ok(cur) = std::env::current_exe() {
        let _ = std::fs::remove_file(old_program(&cur)); // left by an update on Windows
    }
    // The proxy set in the desktop app; without it many providers cannot be
    // reached from some networks.
    if let Some(proxy) = atria_core::proxy::load_file(&home().join(".atria").join("hf-proxy.json")) {
        atria_core::proxy::set(Some(proxy));
    }
    if args.version {
        println!("atria-cli v{} (built {})", env!("CARGO_PKG_VERSION"), env!("BUILD_TIME"));
        return;
    }
    if args.help {
        print_help();
        return;
    }
    if args.init {
        write_starter(&args.config);
        return;
    }

    let rt = tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()
        .expect("runtime");

    if args.update {
        run_update(&rt);
    }

    // one-shot prompt: from args, or (when piped) from stdin
    let mut prompt = args.prompt.unwrap_or_default();
    let piped = !std::io::stdin().is_terminal();
    if prompt.trim().is_empty() && piped {
        let mut buf = String::new();
        if std::io::stdin().read_to_string(&mut buf).is_err() {
            prompt = String::new();
        } else {
            prompt = buf;
        }
    } else if piped {
        // `type notes.txt | atria-cli "summarize"`
        if let Some(text) = piped_text(std::io::stdin()) {
            prompt = format!("{}\n\n{}", prompt.trim(), text.trim_end());
        }
    }
    let interactive = prompt.trim().is_empty();

    let mut cfg = match load_config(&args.config) {
        Ok(c) => c,
        Err(e) => {
            if !args.config.exists() {
                // First run: create the starter config and keep going so the
                // window never flashes closed on a double-click.
                eprintln!(
                    "{} {}",
                    tx!("first run: creating a starter config at", "اولین اجرا: ساخت فایل تنظیمات اولیه در"),
                    c(&args.config.display().to_string(), "90")
                );
                write_starter(&args.config);
                match load_config(&args.config) {
                    Ok(c) => {
                        eprintln!("{}", tx!("edit that file to set your provider/model, then start chatting.", "آن فایل را ویرایش کن (ارائه‌دهنده/مدل) و سپس شروع به گفتگو کن."));
                        eprintln!();
                        c
                    }
                    Err(e2) => {
                        eprintln!("{e2}");
                        fail(2);
                    }
                }
            } else {
                eprintln!("{e}");
                eprintln!("{}", tx!("run `atria-cli --init` to create a config file.", "برای ساخت فایل تنظیمات، `atria-cli --init` را اجرا کن."));
                fail(2);
            }
        }
    };
    set_fa(match args.fa { Some(b) => b, None => cfg.fa });
    if let Some(p) = &args.provider {
        match resolve_provider(p) {
            Some((nm, kind, url)) => {
                cfg.kind = kind.to_string();
                cfg.base_url = url.to_string();
                eprintln!("{} {}  ({})", tx!("provider:", "ارائه‌دهنده:"), nm, c(&url, "90"));
            }
            None => {
                eprintln!(
                    "{}",
                    tx!(format!("unknown provider: {p} — try: {}", provider_names()),
                        format!("ارائه‌دهنده ناشناخته: {p} — این‌ها را امتحان کن: {}", provider_names()))
                );
                fail(2);
            }
        }
    }
    let api_key = std::env::var("ATRIA_API_KEY").unwrap_or_default();
    if api_key.trim().is_empty() && !is_local_server(&cfg.base_url) {
        eprintln!("{}", tx!("ATRIA_API_KEY is not set. Export it — the key is never written to disk.",
            "ATRIA_API_KEY تنظیم نیست. آن را export کن — کلید هرگز در دیسک نوشته نمی‌شود."));
        if interactive {
            eprintln!("{}", tx!("(you can also type /key <value> inside the session)",
                "(هم می‌توانی داخل جلسه /key <value> را بنویسی)"));
            eprint!("{}", tx!("API key: ", "کلید API: "));
            let _ = std::io::stdout().flush();
            let mut k = String::new();
            let _ = std::io::stdin().read_line(&mut k);
            let k = k.trim().to_string();
            if k.is_empty() {
                eprintln!("{}", tx!("no key given — exiting. Set ATRIA_API_KEY or paste one when asked.",
                    "کلیدی وارد نشد — خارج می‌شوم. ATRIA_API_KEY را تنظیم کن یا هنگام سؤال یکی بچسبان."));
                fail(2);
            }
            run_repl(cfg, &args.config, k, args.tools, args.model, args.full);
            return;
        }
        fail(2);
    }

    if interactive {
        run_repl(cfg, &args.config, api_key, args.tools, args.model, args.full);
        return;
    }

    let tools = args.tools.unwrap_or(args.full); // --full without its tools would be pointless
    let session = Session {
        base_url: cfg.base_url,
        model: args.model.clone().unwrap_or(cfg.model),
        kind: cfg.kind,
        api_key,
        tools,
        full: args.full,
    };
    let mut history = vec![atria_core::Message {
        role: atria_core::Role::User,
        content: vec![atria_core::Block::Text {
            text: prompt.trim().to_string(),
        }],
    }];
    let mut staged = Vec::new();
    match run_turn(&rt, &session, &mut history, &mut staged) {
        Ok(_) => {}
        Err(e) => {
            eprintln!("{} {}", c(&tx!("error:", "خطا:"), "31;1"), e);
            fail(1);
        }
    }
    let someone_there = !piped && std::io::stderr().is_terminal();
    for item in staged {
        item.settle(&mut |question| {
            if !someone_there {
                eprintln!("  {}", tx!("not applied: there is nobody to ask here. Use --full or an interactive session.",
                    "اعمال نشد: اینجا کسی برای پرسیدن نیست. از ‎--full یا جلسهٔ تعاملی استفاده کن."));
                return false;
            }
            print_question(question);
            let mut answer = String::new();
            std::io::stdin().read_line(&mut answer).is_ok() && is_yes(&answer)
        });
    }
}

fn print_question(question: &str) {
    eprint!("{} {} ", c("?", "33;1"), rtl(&format!("{question} {}", tx!("[y/N]", "[y/N]"))));
    let _ = std::io::stderr().flush();
}

fn is_yes(answer: &str) -> bool {
    matches!(answer.trim().to_lowercase().as_str(), "y" | "yes" | "بله" | "آره")
}

/// What another program sends beside the question. A pipe on which nothing
/// arrives (as under some schedulers) does not hold the question back.
fn piped_text(mut from: impl Read + Send + 'static) -> Option<String> {
    let (first, arrived) = std::sync::mpsc::channel();
    let reader = std::thread::spawn(move || {
        let mut all = Vec::new();
        let mut one = [0u8; 1];
        let begun = matches!(from.read(&mut one), Ok(1));
        let _ = first.send(());
        if begun {
            all.push(one[0]);
            let _ = from.read_to_end(&mut all);
        }
        all
    });
    arrived.recv_timeout(std::time::Duration::from_secs(1)).ok()?;
    let text = String::from_utf8_lossy(&reader.join().ok()?).into_owned();
    (!text.trim().is_empty()).then_some(text)
}

/// The lines of the terminal. A pasted text arrives as many lines at once and
/// is one message, not one message per line.
struct Lines(std::sync::mpsc::Receiver<std::io::Result<String>>);

impl Lines {
    fn new(from: impl std::io::BufRead + Send + 'static) -> Self {
        let (send, lines) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            for line in from.lines() {
                let failed = line.is_err();
                if send.send(line).is_err() || failed {
                    break;
                }
            }
        });
        Self(lines)
    }

    /// `None` at the end of the input (Ctrl+D).
    fn next(&self) -> Option<std::io::Result<String>> {
        let mut text = match self.0.recv().ok()? {
            Ok(line) => line,
            Err(e) => return Some(Err(e)),
        };
        while let Ok(Ok(more)) = self.0.recv_timeout(std::time::Duration::from_millis(40)) {
            text.push('\n');
            text.push_str(&more);
        }
        Some(Ok(text))
    }
}

fn run_repl(
    cfg: CliConfig,
    cfg_path: &Path,
    api_key: String,
    tools_flag: Option<bool>,
    model_flag: Option<String>,
    full: bool,
) {
    let rt = tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()
        .expect("runtime");
    let mut session = Session {
        base_url: cfg.base_url,
        model: model_flag.unwrap_or(cfg.model),
        kind: cfg.kind,
        api_key,
        tools: tools_flag.unwrap_or(true),
        full,
    };
    let mut history: Vec<atria_core::Message> = Vec::new();
    // The keys of the providers left behind in this session, by their address.
    let mut keys: std::collections::HashMap<String, String> = std::collections::HashMap::new();
    print_banner(&session, cfg_path);

    // One-line update notice. A slow or missing network must not hold the
    // prompt back, so a late answer is dropped.
    let (found, check) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        if let Ok(rt) = tokio::runtime::Builder::new_current_thread().enable_all().build() {
            let _ = found.send(matches!(update_available(&rt), Ok(Some(_))));
        }
    });
    if check.recv_timeout(std::time::Duration::from_millis(1500)) == Ok(true) {
        eprintln!(
            "{} {}",
            c("↑", "35;1"),
            tx!("a newer atria-cli is available — run `atria-cli --update`",
                "نسخهٔ تازه‌تری از atria-cli هست — `atria-cli --update` را اجرا کن")
        );
    }

    // Once an answer was stopped with Ctrl+C, the system no longer ends the
    // program by itself; at the prompt it still should.
    rt.spawn(async {
        while tokio::signal::ctrl_c().await.is_ok() {
            if !TURN_RUNS.load(Ordering::SeqCst) {
                atria_core::code::stop_all_processes();
                println!("\n{}", tx!("bye", "خدا حافظ"));
                std::process::exit(0);
            }
        }
    });

    let lines = Lines::new(std::io::BufReader::new(std::io::stdin()));
    // What became of the changes prepared in the last answer.
    let mut decisions = String::new();
    loop {
        eprint!("{} ", c("❯", "35;1"));
        let _ = std::io::stderr().flush();
        let line = match lines.next() {
            None => {
                println!();
                break; // Ctrl+D / EOF
            }
            Some(Ok(line)) => line,
            Some(Err(e)) => {
                eprintln!("{} {e}", tx!("input error:", "خطای ورودی:"));
                break;
            }
        };
        let line = line.trim().to_string();
        if line.is_empty() {
            continue;
        }
        match parse_slash(&line) {
            Cmd::Exit => break,
            Cmd::Help => print_help(),
            Cmd::Clear => {
                history.clear();
                decisions.clear();
                eprintln!("{}", tx!("conversation cleared (long-term memory is kept)",
                    "گفتگو پاک شد (حافظهٔ بلندمدت حفظ است)"));
            }
            Cmd::Model(Some(name)) => {
                session.model = name;
                eprintln!("{} {}", tx!("model set to:", "مدل تنظیم شد:"), session.model);
            }
            Cmd::Model(None) => {
                eprintln!("{} {}", tx!("model:", "مدل:"), session.model);
                let models = rt.block_on(atria_core::list_models(
                    atria_core::ApiKind::parse(&session.kind),
                    &session.base_url,
                    &session.api_key,
                ));
                match models {
                    Ok(ids) => {
                        let ids: Vec<String> = ids
                            .into_iter()
                            .filter(|m| !m.contains("embedding"))
                            .collect();
                        eprintln!("{} {}", ids.len(), tx!("models from the provider:", "مدل از ارائه‌دهنده:"));
                        for m in ids.iter().take(100) {
                            eprintln!("  {m}");
                        }
                        if ids.len() > 100 {
                            eprintln!("  … {} more", ids.len() - 100);
                        }
                        eprintln!("{}", tx!("set one with: /model <name>", "با /model <name> یکی را انتخاب کن"));
                    }
                    Err(e) => eprintln!("{}\n{}",
                        tx!(format!("could not list models: {e}"), format!("فهرست گرفتن مدل‌ها نشد: {e}")),
                        tx!("set one manually with: /model <name>", "دستی با /model <name> یکی را انتخاب کن")),

                }
            }
            Cmd::Provider(Some(spec)) => {
                let mut parts = spec.splitn(2, char::is_whitespace);
                let name = parts.next().unwrap_or("");
                let custom_url = parts.next().map(str::trim).filter(|u| !u.is_empty());
                match resolve_provider(name) {
                    Some((nm, kind, url)) => {
                        session.kind = kind.to_string();
                        let target = custom_url.unwrap_or(url);
                        session.move_to(target, &mut keys);
                        eprintln!(
                            "{} {nm}  ({})  {}",
                            tx!("provider set to:", "ارائه‌دهنده تنظیم شد:"),
                            c(&session.base_url, "90"),
                            tx!("— /model to pick a model", "— با /model مدل را انتخاب کن")
                        );
                        if session.needs_key() {
                            eprintln!("{}", tx!("this provider has no key yet: /key <value>. The key from before is not sent to it.",
                                "این ارائه‌دهنده هنوز کلید ندارد: /key <value>. کلید قبلی برایش فرستاده نمی‌شود."));
                        }
                    }
                    None => eprintln!(
                        "{}",
                        tx!(format!("unknown provider: {name} — try: {}", provider_names()),
                            format!("ارائه‌دهنده ناشناخته: {name} — این‌ها را امتحان کن: {}", provider_names()))
                    ),
                }
            }
            Cmd::Provider(None) => {
                eprintln!("{} {}  ({})", tx!("provider:", "ارائه‌دهنده:"), session.kind, session.base_url);
                eprintln!("{} {}", tx!("known providers:", "ارائه‌دهنده‌های شناخته‌شده:"), provider_names());
            }
            Cmd::Full(Some(v)) => match v.to_ascii_lowercase().as_str() {
                "on" | "true" | "1" | "yes" | "full" => {
                    session.full = true;
                    eprintln!(
                        "{}",
                        tx!(format!("FULL mode ON — terminal, computer control, files in {}; every command is logged. No admin escalation.", Session::cwd_string()),
                            format!("حالت FULL روشن شد — ترمینال، کنترل رایانه، فایل‌های {}; هر دستور ثبت می‌شود. بدون ارتقاء به admin.", Session::cwd_string()))
                    );
                }
                "off" | "false" | "0" | "no" | "standard" => {
                    session.full = false;
                    eprintln!("{}", tx!("FULL mode OFF — back to standard (web + workspace files).",
                        "حالت FULL خاموش شد — بازگشت به استاندارد (وب + فایل‌های workspace)."));
                }
                other => eprintln!("{}", tx!(format!("usage: /full on | /full off (got: {other})"),
                    format!("استفاده: /full on | /full off (دریافت شد: {other})"))),
            },
            Cmd::Full(None) => {
                let state = if session.full { c("ON", "33;1") } else { c("off", "90") };
                eprintln!("{} {state}", tx!("FULL mode:", "حالت FULL:"));
            }
            Cmd::Key(Some(value)) => {
                session.api_key = value;
                eprintln!("{}", tx!("api key updated for this session (not saved to disk)",
                    "کلید API برای این جلسه به‌روز شد (در دیسک ذخیره نمی‌شود)"));
            }
            Cmd::Key(None) => {
                if session.api_key.is_empty() {
                    eprintln!("{}", tx!("no api key set", "کلید API تنظیم نشده"));
                } else {
                    let head: String = session.api_key.chars().take(4).collect();
                    eprintln!("{} {head}… {}", tx!("api key:", "کلید API:"), tx!("(session only)", "(فقط این جلسه)"));
                }
            }
            Cmd::Lang(enable_fa) => {
                set_fa(enable_fa);
                save_fa(cfg_path, enable_fa);
                eprintln!(
                    "{}",
                    if enable_fa {
                        rtl("زبان رابط: فارسی (راست‌به‌چپ) — /en برای بازگشت به انگلیسی")
                    } else {
                        "UI language: English (left-to-right) — /fa for Persian".to_string()
                    }
                );
            }
            Cmd::Unknown(name) => eprintln!(
                "{}",
                tx!(format!("unknown command: /{name} — try /help"),
                    format!("دستور ناشناخته: /{name} — /help را ببین"))
            ),
            Cmd::Plain if session.needs_key() => {
                eprintln!("{}", tx!("no API key for this provider: /key <value>", "این ارائه‌دهنده کلید ندارد: /key <value>"));
            }
            Cmd::Plain => {
                let told = decisions.clone();
                let before = history.len();
                let turn_line = if decisions.is_empty() { line.clone() } else {
                    format!("[ACTION REVIEW — outcome of what you prepared in your previous answer]\n{}\n\n{line}", std::mem::take(&mut decisions).trim_end())
                };
                let mut staged = Vec::new();
                history.push(atria_core::Message {
                    role: atria_core::Role::User,
                    content: vec![atria_core::Block::Text { text: turn_line }],
                });
                match run_turn(&rt, &session, &mut history, &mut staged) {
                    Ok(_) => {}
                    Err(e) => {
                        eprintln!("{} {}", c(&tx!("error:", "خطا:"), "31;1"), e);
                        history.truncate(before); // the failed turn goes, so it can be asked again
                        decisions = told;
                    }
                }
                for item in staged {
                    decisions += &item.settle(&mut |question| {
                        print_question(question);
                        matches!(lines.next(), Some(Ok(answer)) if is_yes(&answer))
                    });
                    decisions.push('\n');
                }
            }
        }
    }
    println!("{}", tx!("bye", "خدا حافظ"));
}

/* ---------------- tests ---------------- */

#[cfg(test)]
mod tests {
    use super::*;

    fn s(v: &[&str]) -> Vec<String> {
        v.iter().map(|x| to_string(x)).collect()
    }

    fn to_string(x: &str) -> String {
        x.to_string()
    }

    #[test]
    fn only_servers_on_this_computer_need_no_key() {
        for local in ["http://localhost:11434/v1", "http://127.0.0.1:1234/v1", "http://[::1]:8080", "http://LOCALHOST"] {
            assert!(is_local_server(local), "{local}");
        }
        for remote in ["https://api.openai.com/v1", "https://localhost.example.com", "https://example.com/localhost", ""] {
            assert!(!is_local_server(remote), "{remote}");
        }
    }

    #[test]
    fn a_key_stays_with_its_provider() {
        let mut keys = std::collections::HashMap::new();
        let mut session = Session {
            base_url: "https://api.atria-asi.ai".into(), model: "m".into(), kind: "anthropic".into(),
            api_key: "sk-first".into(), tools: true, full: false,
        };
        session.move_to("https://API.atria-asi.ai/v1", &mut keys);
        assert_eq!(session.api_key, "sk-first", "the same server under another path");
        session.move_to("https://api.openai.com/v1", &mut keys);
        assert!(session.api_key.is_empty() && session.needs_key());
        session.api_key = "sk-second".into();
        session.move_to("http://127.0.0.1:11434/v1", &mut keys);
        assert!(session.api_key.is_empty() && !session.needs_key(), "a local server gets no key and needs none");
        session.move_to("https://api.atria-asi.ai", &mut keys);
        assert_eq!(session.api_key, "sk-first");
        session.move_to("https://api.openai.com/v1", &mut keys);
        assert_eq!(session.api_key, "sk-second");
    }

    #[test]
    fn a_model_without_tools_is_not_told_to_use_them() {
        assert!(!system_prompt(false, false).contains("Use the built-in tools"));
        assert!(!system_prompt(true, false).contains("run_command"));
        assert!(system_prompt(false, true).contains("Use the built-in tools"));
        assert!(system_prompt(true, true).contains("run_command"));
    }

    #[test]
    fn slash_commands_parse() {
        assert_eq!(parse_slash("/exit"), Cmd::Exit);
        assert_eq!(parse_slash("/quit"), Cmd::Exit);
        assert_eq!(parse_slash("/q"), Cmd::Exit);
        assert_eq!(parse_slash("/HELP"), Cmd::Help);
        assert_eq!(parse_slash("/?"), Cmd::Help);
        assert_eq!(parse_slash("/clear"), Cmd::Clear);
        assert_eq!(parse_slash("/reset"), Cmd::Clear);
        assert_eq!(parse_slash("/model gpt-4o"), Cmd::Model(Some("gpt-4o".into())));
        assert_eq!(parse_slash("/model"), Cmd::Model(None));
        assert_eq!(parse_slash("/key sk-123"), Cmd::Key(Some("sk-123".into())));
        assert_eq!(parse_slash("/bogus"), Cmd::Unknown("bogus".into()));
    }

    #[test]
    fn plain_text_is_not_a_command() {
        assert_eq!(parse_slash("write a haiku"), Cmd::Plain);
        assert_eq!(parse_slash("  /help  "), Cmd::Help);
    }

    #[test]
    fn args_parse_one_shot_and_flags() {
        let a = parse_args(&s(&["--tools", "hello", "world"]));
        assert_eq!(a.prompt.as_deref(), Some("hello world"));
        assert_eq!(a.tools, Some(true));

        let a = parse_args(&s(&["--no-tools", "--model", "m1", "hi"]));
        assert_eq!(a.tools, Some(false));
        assert_eq!(a.model.as_deref(), Some("m1"));

        let a = parse_args(&s(&["--init"]));
        assert!(a.init);
        assert_eq!(a.prompt, None);
    }

    #[test]
    fn a_misspelled_option_is_not_a_question() {
        assert_eq!(parse_args(&s(&["--modle", "x"])).unknown.as_deref(), Some("--modle"));
        let a = parse_args(&s(&["what does --modle do?"]));
        assert_eq!((a.unknown, a.prompt.as_deref()), (None, Some("what does --modle do?")));
        let a = parse_args(&s(&["--full", "--", "--modle", "is", "text"]));
        assert_eq!((a.full, a.unknown, a.prompt.as_deref()), (true, None, Some("--modle is text")));
        for flag in KNOWN_FLAGS {
            assert_eq!(parse_args(&s(&[flag, "v"])).unknown, None, "{flag}");
        }
    }

    #[test]
    fn a_pasted_text_is_one_message() {
        let lines = Lines::new(std::io::Cursor::new("fn a() {\n    b();\n}\n"));
        assert_eq!(lines.next().unwrap().unwrap(), "fn a() {\n    b();\n}");
        assert!(lines.next().is_none());
    }

    #[test]
    fn piped_text_joins_the_question() {
        assert_eq!(piped_text(std::io::Cursor::new("متن\nدوم\n")).as_deref(), Some("متن\nدوم\n"));
        assert_eq!(piped_text(std::io::Cursor::new("")), None);
        struct Silent;
        impl Read for Silent {
            fn read(&mut self, _: &mut [u8]) -> std::io::Result<usize> {
                std::thread::sleep(std::time::Duration::from_secs(60));
                Ok(0)
            }
        }
        assert_eq!(piped_text(Silent), None);
    }

    #[test]
    fn prepared_changes_are_recognised() {
        let out = "This edit is staged only.\n[ATRIA_PENDING_EDIT:e1]\n[ATRIA_DIFF_STAT:1-0]\n--- current\n+++ proposed\n+hi";
        assert_eq!(Staged::of(out, "a.txt"), Some(Staged::Edit { id: "e1".into(), path: "a.txt".into(), diff: "--- current\n+++ proposed\n+hi".into() }));
        let out = "[ATRIA_PENDING_URL:url-1]\nThe link is only prepared. Address: https://a.b/c\nConfirm to open it.";
        assert_eq!(Staged::of(out, ""), Some(Staged::Url { id: "url-1".into(), url: "https://a.b/c".into() }));
        assert_eq!(Staged::of("ok", ""), None);
        assert!(is_yes(" Y\n") && is_yes("بله") && !is_yes("") && !is_yes("no"));
    }

    #[test]
    fn an_update_replaces_the_program_or_leaves_it() {
        let dir = std::env::temp_dir().join(format!("atria-cli-update-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let cur = dir.join("atria-cli.exe");
        std::fs::write(&cur, "old").unwrap();
        replace_program(&cur, b"new").unwrap();
        assert_eq!(std::fs::read_to_string(&cur).unwrap(), "new");
        assert!(!dir.join("atria-cli.new").exists());
        assert!(replace_program(&dir.join("missing"), b"x").is_err());
        assert!(!dir.join("missing.new").exists());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn provider_catalog_resolves_names_and_aliases() {
        assert_eq!(resolve_provider("openai"), Some(("openai", "openai", "https://api.openai.com/v1")));
        assert_eq!(resolve_provider("anthropic"), Some(("anthropic", "anthropic", "https://api.anthropic.com")));
        assert_eq!(resolve_provider("claude").unwrap().1, "anthropic");
        assert_eq!(resolve_provider("DS").unwrap().1, "openai");
        assert_eq!(resolve_provider("deepseek").unwrap().2, "https://api.deepseek.com/v1");
        assert_eq!(resolve_provider("ollama").unwrap().2, "http://localhost:11434/v1");
        assert_eq!(resolve_provider("deepseekweb").unwrap().1, "deepseekweb");
        assert_eq!(resolve_provider("nope"), None);
        assert_eq!(resolve_provider(""), None);
    }

    #[test]
    fn provider_slash_and_flag_parse() {
        assert_eq!(parse_slash("/provider anthropic"), Cmd::Provider(Some("anthropic".into())));
        assert_eq!(parse_slash("/prov"), Cmd::Provider(None));
        assert_eq!(
            parse_slash("/provider openai http://myproxy:8080/v1"),
            Cmd::Provider(Some("openai http://myproxy:8080/v1".into()))
        );
        let a = parse_args(&s(&["--provider", "groq", "hi"]));
        assert_eq!(a.provider.as_deref(), Some("groq"));
        assert_eq!(a.prompt.as_deref(), Some("hi"));
    }

    #[test]
    fn full_mode_and_update_flags_parse() {
        let a = parse_args(&s(&["--full", "hi"]));
        assert!(a.full);
        assert_eq!(a.prompt.as_deref(), Some("hi"));
        let a = parse_args(&s(&["--dangerous"]));
        assert!(a.full);
        let a = parse_args(&s(&["--update"]));
        assert!(a.update);
        let a = parse_args(&s(&["--version"]));
        assert!(a.version);
        assert_eq!(parse_slash("/full on"), Cmd::Full(Some("on".into())));
        assert_eq!(parse_slash("/full off"), Cmd::Full(Some("off".into())));
        assert_eq!(parse_slash("/full"), Cmd::Full(None));
        assert_eq!(parse_slash("/dangerous on"), Cmd::Full(Some("on".into())));
    }

    #[test]
    fn tool_detail_formats_common_tools() {
        let v = serde_json::json!({"command": "cargo build --release"});
        assert_eq!(tool_detail("run_command", &v), "cargo build --release");

        let v = serde_json::json!({"code": "Get-Process | Measure\nWrite-Output hi", "lang": "powershell"});
        assert!(tool_detail("run_code", &v).starts_with("powershell: Get-Process"));

        let v = serde_json::json!({"query": "rust async"});
        assert_eq!(tool_detail("web_search", &v), "rust async");

        let v = serde_json::json!({"url": "https://example.com/a.pdf"});
        assert_eq!(tool_detail("download_web_file", &v), "https://example.com/a.pdf");

        let v = serde_json::json!({"path": "C:\\proj\\notes.md"});
        assert_eq!(tool_detail("write_file", &v), "C:\\proj\\notes.md");

        let v = serde_json::json!({"area": "power"});
        assert_eq!(tool_detail("open_windows_settings", &v), "power");
        assert_eq!(tool_detail("open_app", &serde_json::json!({"name": "Calculator"})), "Calculator");
        assert_eq!(tool_detail("clipboard", &serde_json::json!({"action": "write", "text": "x"})), "write");
        assert_eq!(tool_detail("screenshot", &serde_json::json!({})), "");

        // unknown tool falls back to a truncated json view — must not panic
        let v = serde_json::json!({"x": [1, 2, 3]});
        assert!(!tool_detail("mystery_tool", &v).is_empty());
    }

    #[test]
    fn paint_is_noop_when_disabled() {
        assert_eq!(paint("hi", "31", false), "hi");
        assert_eq!(paint("hi", "31", true), "\x1b[31mhi\x1b[0m");
    }

    #[test]
    fn sums_hash_of_finds_line() {
        let sums = "aa11  atria.exe\nbb22  Atria-Dawn-win64.zip\ncc33  atria-cli.exe\n";
        assert_eq!(sums_hash_of(sums, "atria-cli.exe"), Some("cc33".into()));
        assert_eq!(sums_hash_of(sums, "missing.exe"), None);
    }

    #[test]
    fn sha256_hex_matches_known_vector() {
        assert_eq!(sha256_hex(b"abc"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    }

    #[test]
    fn tool_end_summary_reads_the_command_report() {
        let out = "The command ran. Exit code: 0\nFolder: /x\nOutput:\nhello-from-mock\nsecond line";
        assert_eq!(tool_end_summary("run_command", out), "exit 0 · hello-from-mock");
        let out2 = "The command ran. Exit code: 1\nFolder: /x\nOutput:\n";
        assert_eq!(tool_end_summary("run_command", out2), "exit 1");
        assert!(tool_end_summary("write_file", "staged\n[ATRIA_PENDING_EDIT:e1]\n+x").starts_with("prepared"));
        // non-terminal or unparseable output falls back to the raw first line
        assert_eq!(tool_end_summary("web_search", "6 results"), "6 results");
        assert_eq!(tool_end_summary("run_command", "boom"), "boom");
    }

    #[test]
    fn truncate_respects_char_boundaries() {
        assert_eq!(truncate_chars("abcdef", 3), "abc…");
        assert_eq!(truncate_chars("ab", 5), "ab");
        assert_eq!(truncate_chars("سلام دنیا", 3), "سلا…");
        assert_eq!(truncate_chars("", 5), "");
    }

    #[test]
    fn first_line_takes_only_the_first() {
        assert_eq!(first_line("a\nb\nc"), "a");
        assert_eq!(first_line("only"), "only");
        assert_eq!(first_line(""), "");
    }
}
