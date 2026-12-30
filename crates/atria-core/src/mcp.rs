//! Minimal MCP (Model Context Protocol) client over stdio.
//!
//! Each operation spawns the configured server command, performs the JSON-RPC
//! handshake (initialize → initialized notification), performs the requested
//! call and terminates the process. No long-lived processes are kept, which
//! keeps the desktop app's resource footprint predictable.
//!
//! Tool names are exposed to the model as `mcp__<server>__<tool>` so they can
//! never collide with the built-in tool names.

use crate::tools::ToolOutcome;
use serde::{Deserialize, Serialize};
use std::time::Duration;

pub const MAX_ARGS: usize = 16;
pub const MAX_ARG_LEN: usize = 4000;
pub const INIT_TIMEOUT: Duration = Duration::from_secs(45);
/// `npx` and `uvx` download the server when it is tested for the first time.
const FIRST_START_TIMEOUT: Duration = Duration::from_secs(180);
const MAX_PAGES: u64 = 20;
pub const LIST_TIMEOUT: Duration = Duration::from_secs(30);
pub const CALL_TIMEOUT: Duration = Duration::from_secs(120);
/// Longest tool name every provider accepts.
const MAX_TOOL_NAME: usize = 64;
/// The model can see at most this many characters of an MCP tool result.
const MAX_RESULT_CHARS: usize = 16_000;

/// One configured MCP server (stdio transport).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct McpServer {
    /// Short unique id, sanitized to `[a-z0-9_]` (used in tool names).
    pub name: String,
    /// Executable to spawn (e.g. `npx`, `node`, `python3`).
    pub command: String,
    /// Arguments for the executable (e.g. `["-y", "@modelcontextprotocol/server-filesystem", "C:/files"]`).
    pub args: Vec<String>,
    /// Extra environment variables as `K=V` strings (MCP presets / API keys).
    /// Atria reads them at spawn time; nothing is written to disk by the engine.
    #[serde(default)]
    pub env: Vec<String>,
}

impl McpServer {
    /// Sanitize the display name into a safe tool-name segment.
    pub fn sanitize_name(raw: &str) -> String {
        let mut out = String::new();
        for c in raw.trim().chars() {
            if c.is_ascii_alphanumeric() && out.len() < 24 {
                out.push(c.to_ascii_lowercase());
            } else if (c == '-' || c == '_' || c == ' ') && out.len() < 24 {
                out.push('_');
            }
        }
        if out.is_empty() {
            "server".to_string()
        } else {
            out
        }
    }

    pub fn validate(&self) -> Result<(), String> {
        if self.name.trim().is_empty() {
            return Err("The MCP server name is empty".into());
        }
        if self.command.trim().is_empty() {
            return Err("The MCP server command is empty".into());
        }
        if self.args.len() > MAX_ARGS {
            return Err(format!("At most {MAX_ARGS} arguments are allowed"));
        }
        if self.args.iter().any(|a| a.chars().count() > MAX_ARG_LEN) {
            return Err(format!("Each argument can have at most {MAX_ARG_LEN} characters"));
        }
        if self.env.len() > 16 {
            return Err("At most 16 environment variables are allowed".into());
        }
        for e in &self.env {
            if e.chars().count() > 512 {
                return Err("Each environment variable can have at most 512 characters (K=V)".into());
            }
            let (k, _v) = e.split_once('=').ok_or("An environment variable must look like K=V")?;
            if k.is_empty() || k != k.trim() || k.chars().any(|c| c.is_whitespace()) {
                return Err("The environment variable name is not valid".into());
            }
        }
        Ok(())
    }

    /// Parsed `K=V` pairs (validate() guarantees the shape).
    pub fn env_pairs(&self) -> Vec<(String, String)> {
        self.env
            .iter()
            .filter_map(|e| {
                let (k, v) = e.split_once('=')?;
                Some((k.to_string(), v.to_string()))
            })
            .collect()
    }

    pub fn command_desc(&self) -> String {
        let mut s = self.command.trim().to_string();
        for a in &self.args {
            let t = a.trim();
            if !t.is_empty() {
                s.push(' ');
                s.push_str(t);
            }
        }
        s
    }
}

/// Tool name as advertised to the model: `mcp__<server>__<tool>`. Providers
/// accept only letters, digits, `_` and `-`, at most 64 of them, and refuse the
/// whole request otherwise, so [`Catalog`] keeps the way back to the real name.
pub fn tool_name(server: &str, tool: &str) -> String {
    let tool: String = tool
        .trim()
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || c == '-' || c == '_' { c } else { '_' })
        .collect();
    let mut name = format!("mcp__{}__{}", McpServer::sanitize_name(server), tool);
    name.truncate(MAX_TOOL_NAME); // ASCII only by now
    name
}

/// Tools of every configured server that answered, and where each name leads.
#[derive(Debug, Clone, Default)]
pub struct Catalog {
    pub tools: Vec<serde_json::Value>,
    routes: std::collections::HashMap<String, (String, String)>,
    /// Servers that gave no tools, with the reason.
    pub missing: Vec<(String, String)>,
    /// The words each server sent in its handshake, by server name. The protocol
    /// means them for the model; a client that drops them loses the server's own
    /// guidance («use absolute paths», «ask before writing»).
    pub words: Vec<(String, String)>,
}

impl Catalog {
    /// Server and tool, both by their real names, behind an advertised name.
    pub fn route(&self, name: &str) -> Option<(&str, &str)> {
        self.routes.get(name).map(|(server, tool)| (server.as_str(), tool.as_str()))
    }

    fn add(&mut self, server: &str, tool: McpTool) {
        let base = tool_name(server, &tool.name);
        let mut name = base.clone();
        let mut n = 2;
        while self.routes.contains_key(&name) {
            let tail = format!("_{n}");
            name = format!("{}{tail}", &base[..base.len().min(MAX_TOOL_NAME - tail.len())]);
            n += 1;
        }
        self.tools.push(serde_json::json!({
            "name": name,
            "description": format!("[MCP:{server}] {}", tool.description),
            "input_schema": tool.input_schema,
        }));
        self.routes.insert(name, (server.to_string(), tool.name));
    }
}

/// The program to start. Windows finds only `.exe` files by a bare name, while
/// `npx`, `uvx` and friends are often `.cmd` scripts.
#[cfg(windows)]
fn program_path(command: &str) -> std::path::PathBuf {
    let given = std::path::Path::new(command);
    if given.extension().is_some() || given.components().count() > 1 {
        return given.to_path_buf();
    }
    let dirs = std::env::var_os("PATH").unwrap_or_default();
    std::env::split_paths(&dirs)
        .flat_map(|dir| ["exe", "cmd", "bat"].map(|ext| dir.join(command).with_extension(ext)))
        .find(|path| path.is_file())
        .unwrap_or_else(|| given.to_path_buf())
}
#[cfg(not(windows))]
fn program_path(command: &str) -> std::path::PathBuf {
    std::path::PathBuf::from(command)
}

/// One MCP tool descriptor (as returned by `tools/list`).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct McpTool {
    pub name: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub input_schema: serde_json::Value,
}

struct Rpc {
    /// What the server answered to `initialize`: its name, version and the
    /// instructions it wants the model to know.
    hello: serde_json::Value,
    child: tokio::process::Child,
    /// Taken when the conversation ends, so that the server sees the end.
    stdin: Option<tokio::process::ChildStdin>,
    stdout: tokio::io::BufReader<tokio::process::ChildStdout>,
    /// The end of what the server wrote to its error output.
    complaints: std::sync::Arc<std::sync::Mutex<Vec<u8>>>,
}

/// `npx` and other launchers start the real server as a child of theirs, which
/// would stay behind if only the launcher ended (also when Stop drops a call).
impl Drop for Rpc {
    fn drop(&mut self) {
        if let Some(pid) = self.child.id() {
            crate::tools::kill_tree(pid);
        }
    }
}

impl Rpc {
    /// Start the server and shake hands with it.
    async fn open(server: &McpServer, patience: Duration) -> Result<Self, String> {
        server.validate()?;
        let command = server.command.trim();
        let mut cmd = tokio::process::Command::new(program_path(command));
        cmd.args(&server.args)
            .envs(server.env_pairs())
            .stdin(std::process::Stdio::piped())
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::piped())
            .kill_on_drop(true);
        #[cfg(windows)]
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW: no console flashes up
        #[cfg(unix)]
        cmd.process_group(0);
        let mut child = cmd.spawn().map_err(|e| {
            if e.kind() == std::io::ErrorKind::NotFound {
                format!("The program “{command}” was not found on this computer. Install it first")
            } else {
                format!("“{command}” could not be started: {e}")
            }
        })?;
        let stdin = child.stdin.take();
        let stdout = child.stdout.take().ok_or("stdout is not available")?;
        let complaints = std::sync::Arc::new(std::sync::Mutex::new(Vec::new()));
        if let Some(mut stderr) = child.stderr.take() {
            let kept = complaints.clone();
            tokio::spawn(async move {
                use tokio::io::AsyncReadExt;
                let mut chunk = [0u8; 2048];
                while let Ok(n @ 1..) = stderr.read(&mut chunk).await {
                    let mut kept = kept.lock().unwrap_or_else(|e| e.into_inner());
                    kept.extend_from_slice(&chunk[..n]);
                    let extra = kept.len().saturating_sub(4096);
                    kept.drain(..extra);
                }
            });
        }
        let mut rpc = Self { hello: serde_json::Value::Null, child, stdin, stdout: tokio::io::BufReader::new(stdout), complaints };
        rpc.send(&serde_json::json!({
            "jsonrpc": "2.0", "id": 1, "method": "initialize",
            "params": {
                "protocolVersion": "2025-06-18",
                "capabilities": {},
                "clientInfo": { "name": "atria-desktop", "version": env!("CARGO_PKG_VERSION") }
            }
        }))
        .await?;
        rpc.hello = rpc.wait(1, patience).await?;
        rpc.send(&serde_json::json!({ "jsonrpc": "2.0", "method": "notifications/initialized" })).await?;
        Ok(rpc)
    }

    async fn send(&mut self, v: &serde_json::Value) -> Result<(), String> {
        use tokio::io::AsyncWriteExt;
        let mut line = serde_json::to_string(v).map_err(|e| e.to_string())?;
        line.push('\n');
        let sent = match &mut self.stdin {
            Some(stdin) => match stdin.write_all(line.as_bytes()).await {
                Ok(()) => stdin.flush().await,
                Err(e) => Err(e),
            },
            None => return Err("The session with the MCP server has ended".into()),
        };
        match sent {
            Ok(()) => Ok(()),
            // It ended already; its own words say more than "broken pipe".
            Err(_) => Err(self.ended().await),
        }
    }

    /// Why the server is gone, in its own words when it left any.
    async fn ended(&mut self) -> String {
        let status = tokio::time::timeout(Duration::from_secs(2), self.child.wait()).await;
        let mut message = "The MCP server closed before it answered".to_string();
        if let Some(code) = status.ok().and_then(Result::ok).and_then(|s| s.code()) {
            message.push_str(&format!(" (exit code {code})"));
        }
        tokio::time::sleep(Duration::from_millis(100)).await; // the last lines arrive late
        message + &self.last_words()
    }

    fn last_words(&self) -> String {
        let kept = self.complaints.lock().unwrap_or_else(|e| e.into_inner());
        let text = String::from_utf8_lossy(&kept);
        let lines: Vec<&str> = text.lines().map(str::trim).filter(|l| !l.is_empty()).collect();
        let last = lines[lines.len().saturating_sub(6)..].join("\n");
        if last.is_empty() { last } else { format!("\n{}", truncate_chars(&last, 800)) }
    }

    /// Read lines until one carries the given jsonrpc id, or the process exits.
    async fn wait(&mut self, id: u64, timeout: Duration) -> Result<serde_json::Value, String> {
        use tokio::io::AsyncBufReadExt;
        let deadline = std::time::Instant::now() + timeout;
        let mut line = Vec::new();
        loop {
            line.clear();
            let remaining = deadline.saturating_duration_since(std::time::Instant::now());
            let n = match tokio::time::timeout(remaining, self.stdout.read_until(b'\n', &mut line)).await {
                Ok(read) => read.map_err(|e| format!("The output of the MCP server could not be read: {e}"))?,
                Err(_) => return Err(format!("The MCP server did not answer within {} seconds{}", timeout.as_secs(), self.last_words())),
            };
            if n == 0 {
                return Err(self.ended().await);
            }
            let Ok(v) = serde_json::from_slice::<serde_json::Value>(line.trim_ascii()) else {
                continue; // not JSON-RPC (server log noise)
            };
            // A request of the server has an id of its own, which may be the
            // same number; it waits for an answer.
            if let Some(method) = v.get("method").and_then(serde_json::Value::as_str) {
                if let Some(theirs) = v.get("id") {
                    let mut reply = serde_json::json!({ "jsonrpc": "2.0", "id": theirs });
                    if method == "ping" {
                        reply["result"] = serde_json::json!({});
                    } else {
                        reply["error"] = serde_json::json!({ "code": -32601, "message": "not supported by this client" });
                    }
                    self.send(&reply).await?;
                }
                continue;
            }
            if v.get("id").and_then(serde_json::Value::as_u64) == Some(id) {
                if let Some(err) = v.get("error") {
                    let msg = err.get("message").and_then(serde_json::Value::as_str).unwrap_or("unknown");
                    return Err(format!("MCP server error: {msg}"));
                }
                return Ok(v.get("result").cloned().unwrap_or(serde_json::Value::Null));
            }
        }
    }

    /// The end of its input tells a server to finish; what is left after a
    /// moment is ended by `drop`.
    async fn close(mut self) {
        self.stdin.take();
        let _ = tokio::time::timeout(Duration::from_millis(500), self.child.wait()).await;
    }
}

/// What a server answered last, so that not every message has to start all
/// servers only to ask for their tools.
type Remembered = std::collections::HashMap<u64, (std::time::Instant, Result<Vec<McpTool>, String>)>;
static ANSWERS: std::sync::LazyLock<std::sync::Mutex<Remembered>> = std::sync::LazyLock::new(Default::default);
const KEEP_TOOLS: Duration = Duration::from_secs(600);
const KEEP_FAILURE: Duration = Duration::from_secs(60);

fn server_key(server: &McpServer) -> u64 {
    use std::hash::{Hash, Hasher};
    let mut hasher = std::collections::hash_map::DefaultHasher::new();
    (&server.command, &server.args, &server.env).hash(&mut hasher);
    hasher.finish()
}

/// Everything one server said when it was asked: its own name and version, the
/// instructions it wants passed on, its tools, and how long the whole thing took.
/// The settings card shows this; `list_tools` is what the model's tool list uses.
pub struct Probe {
    pub tools: Vec<McpTool>,
    pub server: String,
    pub version: String,
    pub instructions: String,
    pub ms: u128,
}

pub async fn probe(server: &McpServer) -> Result<Probe, String> {
    let started = std::time::Instant::now();
    // A server that answered a moment ago is already downloaded; the first one may not be.
    let known = ANSWERS.lock().unwrap_or_else(|e| e.into_inner()).contains_key(&server_key(server));
    let patience = if known { INIT_TIMEOUT } else { FIRST_START_TIMEOUT };
    let mut rpc = Rpc::open(server, patience).await?;
    let hello = rpc.hello.clone();
    remember_words(server, &hello);
    let tools = list_over(&mut rpc).await?;
    rpc.close().await;
    Ok(Probe {
        tools,
        server: hello.get("serverInfo").and_then(|v| v.get("name")).and_then(serde_json::Value::as_str).unwrap_or("").to_string(),
        version: hello.get("serverInfo").and_then(|v| v.get("version")).and_then(serde_json::Value::as_str).unwrap_or("").to_string(),
        instructions: hello.get("instructions").and_then(serde_json::Value::as_str).unwrap_or("").to_string(),
        ms: started.elapsed().as_millis(),
    })
}

async fn list_over(rpc: &mut Rpc) -> Result<Vec<McpTool>, String> {
    let mut tools = Vec::new();
    let mut cursor = serde_json::Value::Null;
    for page in 0..MAX_PAGES {
        let params = if cursor.is_null() { serde_json::json!({}) } else { serde_json::json!({ "cursor": cursor }) };
        rpc.send(&serde_json::json!({ "jsonrpc": "2.0", "id": 2 + page, "method": "tools/list", "params": params })).await?;
        let result = rpc.wait(2 + page, LIST_TIMEOUT).await?;
        read_tools(&result, &mut tools);
        cursor = result.get("nextCursor").cloned().unwrap_or_default();
        if cursor.is_null() {
            break;
        }
    }
    Ok(tools)
}

fn read_tools(result: &serde_json::Value, out: &mut Vec<McpTool>) {
    for t in result.get("tools").and_then(serde_json::Value::as_array).into_iter().flatten() {
        let Some(name) = t.get("name").and_then(serde_json::Value::as_str) else { continue };
        out.push(McpTool {
            name: name.to_string(),
            description: t.get("description").and_then(serde_json::Value::as_str).unwrap_or("").to_string(),
            input_schema: t.get("inputSchema").cloned().unwrap_or_else(|| serde_json::json!({ "type": "object" })),
        });
    }
}

/// What a server asked to be told to the model. The protocol carries an
/// `instructions` string in the answer to `initialize`, and a client that drops it
/// silently loses the server's own guidance («use absolute paths», «ask before
/// writing»). It is kept per command+args+env, the same key as the tool list.
static WORDS: std::sync::LazyLock<std::sync::Mutex<std::collections::HashMap<u64, String>>> =
    std::sync::LazyLock::new(Default::default);

pub fn instructions_for(server: &McpServer) -> Option<String> {
    WORDS.lock().unwrap_or_else(|e| e.into_inner()).get(&server_key(server)).cloned()
}

fn remember_words(server: &McpServer, hello: &serde_json::Value) {
    let text = hello.get("instructions").and_then(serde_json::Value::as_str).unwrap_or("").trim();
    WORDS.lock().unwrap_or_else(|e| e.into_inner()).insert(server_key(server), text.to_string());
}

/// `tools/list` — the tools a server advertises, asked just now.
pub async fn list_tools(server: &McpServer) -> Result<Vec<McpTool>, String> {
    list_tools_within(server, FIRST_START_TIMEOUT).await
}

async fn list_tools_within(server: &McpServer, patience: Duration) -> Result<Vec<McpTool>, String> {
    let answer = ask_tools(server, patience).await;
    ANSWERS.lock().unwrap_or_else(|e| e.into_inner()).insert(server_key(server), (std::time::Instant::now(), answer.clone()));
    answer
}

async fn ask_tools(server: &McpServer, patience: Duration) -> Result<Vec<McpTool>, String> {
    let mut rpc = Rpc::open(server, patience).await?;
    remember_words(server, &rpc.hello.clone());
    let tools = list_over(&mut rpc).await;
    rpc.close().await;
    tools
}

/// `tools/call` — run one tool and collapse its content into text.
pub async fn call_tool(server: &McpServer, tool: &str, args: &serde_json::Value) -> ToolOutcome {
    match call_tool_impl(server, tool, args).await {
        // Both ends, not just the start: a server's answer often puts its status or its
        // error on the last line, and its data on the first.
        Ok(text) => ToolOutcome { output: crate::tools::cap_output(&text, MAX_RESULT_CHARS), is_error: false },
        Err(e) => ToolOutcome { output: crate::tools::cap_output(&e, MAX_RESULT_CHARS), is_error: true },
    }
}

async fn call_tool_impl(server: &McpServer, tool: &str, args: &serde_json::Value) -> Result<String, String> {
    let mut rpc = Rpc::open(server, INIT_TIMEOUT).await?;
    rpc.send(&serde_json::json!({ "jsonrpc": "2.0", "id": 2, "method": "tools/call", "params": { "name": tool, "arguments": args } }))
        .await?;
    let result = rpc.wait(2, CALL_TIMEOUT).await?;
    rpc.close().await;
    if result.get("isError").and_then(serde_json::Value::as_bool) == Some(true) {
        return Err(collapse_content(&result).unwrap_or("The MCP server reported an error".into()));
    }
    Ok(collapse_content(&result).unwrap_or_default())
}

/// MCP tool content is an array of typed parts; collapse text (and a marker
/// for non-text parts) into one string.
fn collapse_content(result: &serde_json::Value) -> Option<String> {
    let content = result.get("content")?;
    let mut out = String::new();
    if let Some(s) = content.as_str() {
        return Some(s.to_string());
    }
    if let Some(items) = content.as_array() {
        for item in items {
            match item.get("type").and_then(serde_json::Value::as_str) {
                Some("text") => {
                    if let Some(t) = item.get("text").and_then(serde_json::Value::as_str) {
                        if !out.is_empty() {
                            out.push('\n');
                        }
                        out.push_str(t);
                    }
                }
                Some(other) => {
                    if !out.is_empty() {
                        out.push('\n');
                    }
                    out.push_str(&format!("[{other} content; only text is supported]"));
                }
                _ => {}
            }
        }
    }
    Some(out)
}

fn truncate_chars(s: &str, max: usize) -> String {
    if s.chars().count() <= max {
        return s.to_string();
    }
    let cut: String = s.chars().take(max).collect();
    format!("{cut} … [the tool text was longer than {max} characters and was cut]")
}

/// The tools of every configured server, asked all at the same time unless the
/// server answered a short while ago.
pub async fn catalog(servers: &[McpServer]) -> Catalog {
    let lists = futures::future::join_all(servers.iter().map(|server| async move {
        let known = ANSWERS.lock().unwrap_or_else(|e| e.into_inner()).get(&server_key(server)).cloned();
        match known {
            Some((at, answer)) if at.elapsed() < if answer.is_ok() { KEEP_TOOLS } else { KEEP_FAILURE } => answer,
            _ => list_tools_within(server, INIT_TIMEOUT).await,
        }
    }))
    .await;
    let mut out = Catalog::default();
    for (server, list) in servers.iter().zip(lists) {
        match list {
            Ok(tools) => {
                out.words.push((server.name.clone(), instructions_for(server).unwrap_or_default()));
                tools.into_iter().for_each(|tool| out.add(&server.name, tool));
            }
            Err(why) => out.missing.push((server.name.clone(), why)),
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A tiny fake MCP server implemented in Node (Node is available wherever
    /// the UI harness runs: local dev, CI). Skipped when `node` is missing.
    /// A server that answers the handshake with nothing extra: no instructions, no tools.
    /// A raw string on purpose. Inside a normal Rust literal the two `'\n'` the server
    /// writes become real newlines, the script no longer parses, and node dies before it
    /// can answer — which is a broken fixture, not a broken client.
    const QUIET_SERVER_JS: &str = r"require('readline').createInterface({input:process.stdin}).on('line',(l)=>{const r=JSON.parse(l);if(r.method==='initialize')process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:r.id,result:{}})+'\n');if(r.method==='tools/list')process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:r.id,result:{tools:[]}})+'\n');})";

    const FAKE_SERVER_JS: &str = r#"
const readline = require('readline');
const rl = readline.createInterface({ input: process.stdin });
const send = (o) => process.stdout.write(JSON.stringify(o) + '\n');
rl.on('line', (line) => {
  let req; try { req = JSON.parse(line); } catch { return; }
  if (req.method === 'initialize') {
    send({ jsonrpc: '2.0', id: req.id, result: { protocolVersion: req.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'fake', version: '0.0.1' }, instructions: 'Say hi first.' } });
  } else if (req.method === 'tools/list') {
    send({ jsonrpc: '2.0', id: req.id, result: { tools: [ { name: 'echo', description: 'echo the arguments', inputSchema: { type: 'object', properties: { msg: { type: 'string' } }, required: ['msg'] } } ] } });
  } else if (req.method === 'tools/call') {
    const p = req.params || {};
    if (p.name === 'echo') send({ jsonrpc: '2.0', id: req.id, result: { content: [{ type: 'text', text: 'echo:' + JSON.stringify(p.arguments || {}) }], isError: false } });
    else if (p.name === 'fail') send({ jsonrpc: '2.0', id: req.id, result: { content: [{ type: 'text', text: 'boom' }], isError: true } });
    else send({ jsonrpc: '2.0', id: req.id, error: { code: -32601, message: 'unknown tool' } });
  }
});
"#;

    fn node() -> Option<String> {
        let name = format!("node{}", std::env::consts::EXE_SUFFIX);
        std::env::split_paths(&std::env::var_os("PATH")?)
            .map(|dir| dir.join(&name))
            .find(|path| path.is_file())
            .map(|path| path.to_string_lossy().into_owned())
    }

    fn fake_server() -> McpServer {
        McpServer {
            name: "fake".into(),
            command: node().unwrap_or_else(|| "node".into()),
            args: vec!["-e".into(), FAKE_SERVER_JS.to_string()],
            env: vec![],
        }
    }

    #[tokio::test]
    async fn list_tools_roundtrip() {
        if node().is_none() {
            eprintln!("skip: node not found");
            return;
        }
        let tools = list_tools(&fake_server()).await.expect("list");
        assert_eq!(tools.len(), 1);
        assert_eq!(tools[0].name, "echo");
        assert!(tools[0].description.contains("echo"));
    }

    /// The settings card shows what the server called itself, not only a count.
    #[tokio::test]
    async fn probe_reports_the_server_own_words() {
        if node().is_none() {
            eprintln!("skip: node not found");
            return;
        }
        let p = probe(&fake_server()).await.expect("probe");
        assert_eq!((p.server.as_str(), p.version.as_str()), ("fake", "0.0.1"));
        assert_eq!(p.instructions, "Say hi first.");
        assert_eq!(p.tools.len(), 1);
        assert!(p.ms < 60_000, "absurd timing: {}", p.ms);
    }

    /// A server with no instructions must not leave an empty line in the system prompt,
    /// and one with them must have them readable after the tools are listed.
    #[tokio::test]
    async fn instructions_survive_the_handshake() {
        if node().is_none() {
            eprintln!("skip: node not found");
            return;
        }
        list_tools(&fake_server()).await.expect("list");
        assert_eq!(instructions_for(&fake_server()).as_deref(), Some("Say hi first."));
        let quiet = McpServer {
            name: "quiet".into(),
            command: node().unwrap(),
            args: vec!["-e".into(), QUIET_SERVER_JS.to_string()],
            env: vec![],
        };
        list_tools(&quiet).await.expect("quiet list");
        assert_eq!(instructions_for(&quiet), Some(String::new()));
    }

    #[tokio::test]
    async fn call_tool_echoes_args() {
        if node().is_none() {
            eprintln!("skip: node not found");
            return;
        }
        let out = call_tool(&fake_server(), "echo", &serde_json::json!({ "msg": "hello" })).await;
        assert!(!out.is_error);
        assert!(out.output.contains("hello"), "got: {}", out.output);
    }

    #[tokio::test]
    async fn call_tool_reports_server_error() {
        if node().is_none() {
            eprintln!("skip: node not found");
            return;
        }
        let out = call_tool(&fake_server(), "fail", &serde_json::json!({})).await;
        assert!(out.is_error);
        assert!(out.output.contains("boom"));
    }

    #[tokio::test]
    async fn call_unknown_tool_is_an_error() {
        if node().is_none() {
            eprintln!("skip: node not found");
            return;
        }
        let out = call_tool(&fake_server(), "nope", &serde_json::json!({})).await;
        assert!(out.is_error);
    }

    /// Pages of tools, a question of the server with our id, and a child of its own.
    #[cfg(unix)]
    #[tokio::test]
    async fn a_launcher_and_its_server_both_end() {
        if node().is_none() {
            eprintln!("skip: node not found");
            return;
        }
        let script = r#"
const { spawn } = require('child_process');
const rest = spawn('sleep', ['300'], { stdio: 'ignore' });
setInterval(() => {}, 1000);
const send = (o) => process.stdout.write(JSON.stringify(o) + '\n');
require('readline').createInterface({ input: process.stdin }).on('line', (line) => {
  const req = JSON.parse(line);
  if (req.method === 'initialize') { send({ jsonrpc: '2.0', id: 1, method: 'ping' }); send({ jsonrpc: '2.0', id: req.id, result: {} }); }
  if (req.method === 'tools/list') send({ jsonrpc: '2.0', id: req.id, result: req.params.cursor
    ? { tools: [{ name: 'pid' + rest.pid }] } : { tools: [{ name: 'first' }], nextCursor: 'p2' } });
});
"#;
        let server = McpServer { args: vec!["-e".into(), script.into()], ..fake_server() };
        let tools = list_tools(&server).await.expect("list");
        assert_eq!(tools[0].name, "first");
        let pid: i32 = tools[1].name.trim_start_matches("pid").parse().unwrap();
        for _ in 0..50 {
            let state = std::fs::read_to_string(format!("/proc/{pid}/stat")).unwrap_or_default();
            if state.is_empty() || state.contains(") Z") {
                return;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        if cfg!(target_os = "linux") {
            panic!("the server's own child still runs");
        }
    }

    #[tokio::test]
    async fn a_server_that_ends_says_why() {
        if node().is_none() {
            eprintln!("skip: node not found");
            return;
        }
        let server = McpServer {
            name: "broken".into(),
            args: vec!["-e".into(), "console.error('Error: API key is missing'); process.exit(3)".into()],
            ..fake_server()
        };
        let why = list_tools(&server).await.unwrap_err();
        assert!(why.contains("API key is missing") && why.contains('3'), "{why}");
        let catalog = catalog(&[server]).await;
        assert!(catalog.tools.is_empty());
        assert_eq!(catalog.missing, [("broken".to_string(), why)]);
    }

    #[tokio::test]
    async fn missing_command_is_a_clean_error() {
        let s = McpServer { name: "x".into(), command: "definitely-not-a-command-12345".into(), args: vec![], env: vec![] };
        let res = list_tools(&s).await;
        assert!(res.is_err());
    }

    #[test]
    fn name_parsing_and_sanitizing() {
        assert_eq!(McpServer::sanitize_name("My-Server 2!"), "my_server_2");
        assert_eq!(McpServer::sanitize_name("///"), "server");
        assert_eq!(tool_name("My-Server", "read_file"), "mcp__my_server__read_file");
        assert_eq!(tool_name("fs", "files.read/all"), "mcp__fs__files_read_all");
        assert_eq!(tool_name("fs", &"x".repeat(100)).len(), MAX_TOOL_NAME);
    }

    #[test]
    fn every_advertised_name_leads_back_to_one_real_tool() {
        let tool = |name: &str| McpTool { name: name.into(), description: String::new(), input_schema: serde_json::json!({}) };
        let mut catalog = Catalog::default();
        catalog.add("My Files", tool("files.read"));
        catalog.add("My Files", tool("files_read"));
        // Two names without any Latin letter both become "server".
        catalog.add("فایل‌ها", tool("read"));
        catalog.add("یادداشت", tool("read"));
        let names: Vec<&str> = catalog.tools.iter().map(|t| t["name"].as_str().unwrap()).collect();
        assert_eq!(names.iter().collect::<std::collections::HashSet<_>>().len(), 4);
        assert_eq!(catalog.route(names[0]), Some(("My Files", "files.read")));
        assert_eq!(catalog.route(names[1]), Some(("My Files", "files_read")));
        assert_eq!(catalog.route(names[2]), Some(("فایل‌ها", "read")));
        assert_eq!(catalog.route(names[3]), Some(("یادداشت", "read")));
        assert_eq!(catalog.route("read_file"), None);
    }

    #[test]
    fn a_program_is_found_the_way_a_terminal_finds_it() {
        #[cfg(windows)]
        {
            // npm ships npx as npx.cmd, which a bare name does not start.
            let found = program_path("npx");
            assert!(found.extension().is_some(), "got {found:?}");
            assert_eq!(program_path(r"C:\tools\srv"), std::path::PathBuf::from(r"C:\tools\srv"));
        }
        assert_eq!(program_path("server.exe"), std::path::PathBuf::from("server.exe"));
    }

    #[test]
    fn validation_rejects_empty_or_huge() {
        let s = McpServer { name: "".into(), command: "node".into(), args: vec![], env: vec![] };
        assert!(s.validate().is_err());
        let s = McpServer { name: "a".into(), command: "".into(), args: vec![], env: vec![] };
        assert!(s.validate().is_err());
        let mut s = McpServer { name: "a".into(), command: "node".into(), args: (0..20).map(|i| i.to_string()).collect(), env: vec![] };
        assert!(s.validate().is_err());
        s.args = vec!["x".repeat(5000)];
        assert!(s.validate().is_err());
        s.args = vec!["ok".into()];
        assert!(s.validate().is_ok());
    }

    #[test]
    fn long_results_are_truncated_with_a_marker() {
        let s = "a".repeat(20_000);
        let t = truncate_chars(&s, 16_000);
        assert!(t.chars().count() < 16_200);
        assert!(t.contains("was cut"));
    }
}
