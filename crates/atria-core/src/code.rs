//! The coding environment behind Codex mode and Full Access: precise edits,
//! code search, git state, background processes, the working plan, the user's
//! decision on each action, and what the model is told about the project.
//!
//! Every path goes through the same checks as the other file tools
//! (`tools::resolve_scoped_path`), and git is only ever asked to read.

use crate::tools::{
    cap_output, command_folder, contains_credential_material, inside_root, is_protected_file_component, kill_command_tree, new_id,
    plain_path, read_utf8_file_capped, resolve_file_target, resolve_scoped_path, shell, user_profile_root,
    validate_command, ToolOutcome, MAX_WRITE,
};
use serde::Serialize;
use serde_json::{json, Value};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};

/// A lock that a panic elsewhere cannot make unusable.
fn locked<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

/// How far Codex mode may go without the user. Full Access is a separate,
/// wider switch and does not use this.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum CodeAccess {
    /// Look only: no edits and no commands.
    Read,
    /// Every edit and command waits for the user's click, then really runs.
    Ask,
    /// Edits (with a backup) and commands run at once, all logged.
    #[default]
    Auto,
}

impl CodeAccess {
    pub fn parse(value: &str) -> Self {
        match value.trim() {
            "read" => Self::Read,
            "ask" => Self::Ask,
            _ => Self::Auto,
        }
    }
}

// ---------------------------------------------------------------------------
// Catalog
// ---------------------------------------------------------------------------

/// Tools that change something and therefore wait for the user in `Ask`.
pub fn needs_decision(name: &str) -> bool {
    matches!(name, "write_file" | "edit_file" | "run_command" | "run_code" | "start_process")
}

/// `terminal`: the user allows commands. `plan`: this is a coding session.
pub fn code_tool_catalog(access: CodeAccess, terminal: bool, plan: bool) -> Vec<Value> {
    let mut tools = vec![
        json!({
            "name": "search_files",
            "description": "Search the text of the project files for the string in query and get back path:line: text. Honours .gitignore and skips binaries, dependencies and build output; use it instead of reading many files one by one. path narrows the search to a folder or file, glob to files whose name matches, regex says whether query is a pattern, case_sensitive forces matching, context adds lines around each hit, max_results caps the list. Set regex false for a plain string: a pattern with nothing to match fails like a typo, while a literal query that finds nothing is reported as absent.",
            "input_schema": { "type": "object", "properties": {
                "query": { "type": "string", "description": "regular expression; text that is not a valid expression is searched as it is" },
                "path": { "type": "string", "description": "folder or file to search in (default: the whole project)" },
                "glob": { "type": "string", "description": "only files whose path matches, e.g. '*.rs' or 'src/**/*.{ts,tsx}'" },
                "regex": { "type": "boolean", "description": "false searches for the exact text (default true)" },
                "case_sensitive": { "type": "boolean", "description": "default: only when the query has a capital letter" },
                "context": { "type": "integer", "description": "lines to show around each match, 0 to 5 (default 0)" },
                "max_results": { "type": "integer", "description": "how many matching lines to return, 1 to 300 (default 100)" }
            }, "required": ["query"] }
        }),
        json!({
            "name": "find_files",
            "description": "List project files recursively, chosen by the name or pattern in pattern. Without pattern it lists the whole project; path limits the listing to one folder. Honours .gitignore.",
            "input_schema": { "type": "object", "properties": {
                "pattern": { "type": "string", "description": "part of a name ('login') or a glob ('**/*.test.ts')" },
                "path": { "type": "string", "description": "folder to look in (default: the whole project)" }
            } }
        }),
        json!({
            "name": "git_changes",
            "description": "Read-only: the git branch, the changed files and their diff against the last commit. Pass path to see only that file's diff (optional). Changes nothing.",
            "input_schema": { "type": "object", "properties": {
                "path": { "type": "string", "description": "only this file (optional)" }
            } }
        }),
    ];
    if access != CodeAccess::Read {
        let when = if access == CodeAccess::Ask {
            "The user sees the diff first; the call returns once they accepted or rejected it."
        } else {
            "Applied at once, with a backup the user can restore."
        };
        tools.push(json!({
            "name": "edit_file",
            "description": format!("Change part of an existing text file by replacing exact text. Prefer this over write_file for existing files. {when} old_text must appear exactly once unless replace_all is set: copy it from read_file with its indentation and enough lines around it. For several changes in one file pass 'edits'; they are applied in order, all or none."),
            "input_schema": { "type": "object", "properties": {
                "path": { "type": "string", "description": "file path, the same as for read_file" },
                "old_text": { "type": "string", "description": "the text to replace" },
                "new_text": { "type": "string", "description": "the text that takes its place (empty deletes it)" },
                "replace_all": { "type": "boolean", "description": "replace every occurrence" },
                "edits": { "type": "array", "description": "several replacements instead of old_text/new_text", "items": {
                    "type": "object",
                    "properties": { "old_text": { "type": "string" }, "new_text": { "type": "string" }, "replace_all": { "type": "boolean" } },
                    "required": ["old_text", "new_text"]
                } }
            }, "required": ["path"] }
        }));
        if terminal {
            tools.push(json!({
                "name": "start_process",
                "description": "Start a command that keeps running, such as a dev server or a watcher, and return after its first output; run_command would block on these until its time limit. command is the exact line, name a short label the user sees, cwd a subfolder to run in. The user sees every running process and can stop it; all of them end with the app. Read it with process_output, stop it with stop_process.",
                "input_schema": { "type": "object", "properties": {
                    "command": { "type": "string", "description": "the exact command line, e.g. 'npm run dev'" },
                    "cwd": { "type": "string", "description": "subfolder of the working folder (optional)" },
                    "name": { "type": "string", "description": "short label for the user (optional)" }
                }, "required": ["command"] }
            }));
            tools.push(json!({
                "name": "process_output",
                "description": "New output of the process with this id, started with start_process, and whether it still runs. wait_secs holds output back for up to that many seconds (default 0, so it answers at once); read it again after a while rather than guessing that a server has come up.",
                "input_schema": { "type": "object", "properties": {
                    "id": { "type": "string", "description": "the id that start_process returned" },
                    "wait_secs": { "type": "integer", "description": "wait up to this long for new output, 0 to 60 (default 0)" }
                }, "required": ["id"] }
            }));
            tools.push(json!({
                "name": "stop_process",
                "description": "Stop the process with this id, started with start_process, together with everything it started.",
                "input_schema": { "type": "object", "properties": { "id": { "type": "string", "description": "the id that start_process returned" } }, "required": ["id"] }
            }));
        }
    }
    if plan {
        tools.push(json!({
            "name": "update_plan",
            "description": "Show the user your plan as a checklist. Use it for work with three or more steps, send the whole list each time, and keep exactly one step active while you work.",
            "input_schema": { "type": "object", "properties": {
                "steps": { "type": "array", "description": "the whole plan, 1 to 20 steps; each step is content plus a status of pending, in_progress or completed", "minItems": 1, "maxItems": 20, "items": {
                    "type": "object",
                    "properties": {
                        "title": { "type": "string", "description": "one short line, in the user's language" },
                        "status": { "type": "string", "enum": ["pending", "active", "done"] }
                    },
                    "required": ["title", "status"]
                } }
            }, "required": ["steps"] }
        }));
    }
    tools
}

/// Make the general file and terminal tools match the access: reading only
/// leaves out what changes something, asking says that the user decides.
pub fn fit_catalog(tools: &mut Vec<Value>, access: CodeAccess) {
    match access {
        CodeAccess::Auto => {}
        CodeAccess::Read => tools.retain(|t| !needs_decision(t["name"].as_str().unwrap_or(""))),
        CodeAccess::Ask => {
            for tool in tools {
                let text = match tool["name"].as_str().unwrap_or("") {
                    "write_file" => "Create a text file or replace a whole one. The user sees the diff first; the call returns once they accepted or rejected it. A backup is kept. Use the same paths as read_file; a path starting with ~/ reaches the user's home folder. Protected credential, browser and system locations are blocked.",
                    "run_command" => "Run a terminal command on this computer (Windows cmd /C, POSIX sh -c). The user sees the exact command first; the call returns its output once they accepted it, or says that they rejected it. Working folder: the active project folder when set, otherwise the workspace. No admin escalation. Commands are limited to 10 minutes; longer output is trimmed in the middle, so the beginning and the end both arrive — filter with findstr/grep when you need a specific line. Use it for builds, tests, installs and git.",
                    "run_code" => "Save code as a temporary script and run it with its interpreter (python, javascript/node, powershell, bat, sh). The user sees the code first; the call returns its output once they accepted it. Use for short scripts where a one-line command is awkward.",
                    _ => continue,
                };
                tool["description"] = Value::String(text.into());
            }
        }
    }
}

/// Run one of the tools above that needs no approval. `None`: not one of them.
pub async fn execute_code_tool(name: &str, input: &Value, root: &Path) -> Option<ToolOutcome> {
    if !matches!(
        name,
        "search_files" | "find_files" | "git_changes" | "start_process" | "process_output" | "stop_process" | "update_plan"
    ) {
        return None;
    }
    let (name, input, root) = (name.to_string(), input.clone(), root.to_path_buf());
    let work = tokio::task::spawn_blocking(move || {
        let text = |key: &str| input[key].as_str().unwrap_or("").trim().to_string();
        match name.as_str() {
            "search_files" => search_files(&input, &root),
            "find_files" => find_files(&text("pattern"), &text("path"), &root),
            "git_changes" => git_changes(&text("path"), &root),
            "start_process" => start_process(&input, &root),
            "process_output" => process_news(&text("id"), input["wait_secs"].as_u64().unwrap_or(0).min(60)),
            "stop_process" => stop_process(&text("id")),
            _ => update_plan(&input),
        }
    });
    Some(match work.await.unwrap_or_else(|_| Err("the tool stopped unexpectedly".into())) {
        Ok(output) => ToolOutcome { output, is_error: false },
        Err(output) => ToolOutcome { output, is_error: true },
    })
}

// ---------------------------------------------------------------------------
// Paths
// ---------------------------------------------------------------------------

/// `~/notes.txt` as a path below the home folder, where that is allowed.
/// Writes could reach the home folder already while reads could not, so the
/// model was unable to look at a file it had just written.
pub fn at_home(input: &Value, root: &Path, allowed: bool) -> (PathBuf, Value) {
    let raw = input["path"].as_str().unwrap_or("").trim();
    let rest = if raw == "~" { Some("") } else { raw.strip_prefix("~/").or_else(|| raw.strip_prefix("~\\")) };
    let home = user_profile_root().filter(|_| allowed);
    // Commands print absolute paths; those below the home folder work too.
    let rest = rest.map(str::to_string).or_else(|| {
        let home = home.as_ref()?;
        if inside_root(raw, root).is_some() { None } else { inside_root(raw, home) }
    });
    match (rest, home) {
        (Some(rest), Some(home)) => {
            let mut input = input.clone();
            input["path"] = Value::String(rest);
            (home, input)
        }
        _ => (root.to_path_buf(), input.clone()),
    }
}

/// `path` relative to `root` after every check, and the plain path to open.
/// The resolved path of `ScopedPath` is not used for git or listings: on
/// Windows it carries a prefix that other programs do not accept.
fn inside(root: &Path, path: &str, allow_missing: bool) -> Result<(String, PathBuf), String> {
    let (base, relative) = resolve_file_target(root, path, false)?;
    let scoped = resolve_scoped_path(&base, if relative.is_empty() { "." } else { &relative }, allow_missing)?;
    let full = if scoped.relative.is_empty() { root.to_path_buf() } else { root.join(&scoped.relative) };
    Ok((scoped.relative, full))
}

/// Folders that hold dependencies or build output. Only used outside git
/// repositories; inside one, .gitignore decides.
const SKIP_DIRS: &[&str] = &[
    "node_modules", "target", "dist", "build", "out", "coverage", "vendor", "__pycache__", "venv", ".venv", ".tox",
    ".git", ".hg", ".svn", ".next", ".nuxt", ".svelte-kit", ".turbo", ".cache", ".gradle", ".idea", ".vs",
    ".mypy_cache", ".pytest_cache", ".dart_tool", "Pods", "DerivedData",
];
const MAX_FILES: usize = 40_000;

/// Every file worth looking at below `root`, relative to it and sorted.
pub fn project_files(root: &Path) -> Vec<String> {
    let mut files: Vec<String> = git(root, &["ls-files", "-co", "--exclude-standard", "-z"])
        .map(|raw| String::from_utf8_lossy(&raw).split('\0').filter(|f| !f.is_empty()).map(str::to_string).collect())
        .unwrap_or_default();
    if files.is_empty() {
        files = walk(root, "");
    }
    files.truncate(MAX_FILES);
    files.retain(|f| !f.split('/').any(is_protected_file_component));
    files.sort();
    files.dedup();
    files
}

fn walk(root: &Path, start: &str) -> Vec<String> {
    let mut files = Vec::new();
    let mut folders = vec![start.to_string()];
    while let Some(folder) = folders.pop() {
        let Ok(entries) = std::fs::read_dir(root.join(&folder)) else { continue };
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().to_string();
            let path = if folder.is_empty() { name.clone() } else { format!("{folder}/{name}") };
            // A link could lead out of the project or in circles.
            let Ok(kind) = entry.file_type() else { continue };
            if kind.is_symlink() || is_protected_file_component(&name) {
                continue;
            }
            if kind.is_dir() {
                if !SKIP_DIRS.contains(&name.as_str()) && path.split('/').count() < 24 {
                    folders.push(path);
                }
            } else if kind.is_file() {
                files.push(path);
            }
            if files.len() >= MAX_FILES {
                return files;
            }
        }
    }
    files
}

/// The files below one folder. An ignored folder that is named explicitly is
/// still listed.
fn files_in(root: &Path, folder: &str) -> Result<Vec<String>, String> {
    let (relative, full) = inside(root, folder, false)?;
    if full.is_file() {
        return Ok(vec![relative]);
    }
    let mut files = project_files(root);
    if !relative.is_empty() {
        let head = format!("{relative}/");
        files.retain(|f| f.starts_with(&head));
        if files.is_empty() {
            files = walk(root, &relative);
            files.sort();
        }
    }
    Ok(files)
}

/// `*`, `**`, `?` and `{a,b}` as in .gitignore. Brackets are ordinary letters,
/// because web frameworks use them in file names (`[id].tsx`).
fn glob_regex(glob: &str) -> Result<regex::Regex, String> {
    let glob = glob.trim().replace('\\', "/");
    let glob = glob.trim_start_matches("./").trim_start_matches('/');
    let mut out = String::from("(?i)^");
    if !glob.contains('/') {
        out.push_str("(?:.*/)?");
    }
    let chars: Vec<char> = glob.chars().collect();
    let mut open = 0;
    let mut i = 0;
    while i < chars.len() {
        match chars[i] {
            '*' if chars.get(i + 1) == Some(&'*') => {
                i += 1;
                if chars.get(i + 1) == Some(&'/') {
                    i += 1;
                    out.push_str("(?:.*/)?");
                } else {
                    out.push_str(".*");
                }
            }
            '*' => out.push_str("[^/]*"),
            '?' => out.push_str("[^/]"),
            '{' => {
                open += 1;
                out.push_str("(?:");
            }
            '}' if open > 0 => {
                open -= 1;
                out.push(')');
            }
            ',' if open > 0 => out.push('|'),
            c => out.push_str(&regex::escape(&c.to_string())),
        }
        i += 1;
    }
    out.push_str(&")".repeat(open));
    out.push('$');
    regex::Regex::new(&out).map_err(|_| format!("'{glob}' is not a valid pattern"))
}

fn find_files(pattern: &str, folder: &str, root: &Path) -> Result<String, String> {
    const SHOWN: usize = 400;
    let mut files = files_in(root, folder)?;
    if pattern.contains(['*', '?', '{']) {
        let glob = glob_regex(pattern)?;
        files.retain(|f| glob.is_match(f));
    } else if !pattern.is_empty() {
        let part = pattern.to_lowercase().replace('\\', "/");
        files.retain(|f| f.to_lowercase().contains(&part));
    }
    // git also lists files that were deleted but not committed yet.
    files.retain(|f| root.join(f).is_file());
    let total = files.len();
    let mut shown: Vec<String> = files.into_iter().take(SHOWN).collect();
    if shown.is_empty() {
        return Ok(if pattern.is_empty() { "(no files)".into() } else { format!("no file matches '{pattern}'") });
    }
    if total > SHOWN {
        shown.push(format!("… {} more; use a narrower pattern or path", total - SHOWN));
    }
    Ok(shown.join("\n"))
}

/// Files for the «@» list in the composer: names first, then the rest of the path.
pub fn suggest_files(root: &Path, query: &str, limit: usize) -> Vec<String> {
    let part = query.trim().to_lowercase();
    let mut found: Vec<(u8, usize, String)> = project_files(root)
        .into_iter()
        .filter_map(|f| {
            let lower = f.to_lowercase();
            let name = lower.rsplit('/').next().unwrap_or(&lower).to_string();
            let rank = if part.is_empty() || name.starts_with(&part) {
                0
            } else if name.contains(&part) {
                1
            } else if lower.contains(&part) {
                2
            } else {
                return None;
            };
            Some((rank, f.matches('/').count(), f))
        })
        .collect();
    found.sort();
    found.into_iter().map(|(_, _, f)| f).take(limit).collect()
}

// ---------------------------------------------------------------------------
// Search
// ---------------------------------------------------------------------------

const MAX_SEARCHED_FILE: u64 = 1024 * 1024;
const SEARCH_TIME: Duration = Duration::from_secs(20);
const SEARCH_OUTPUT: usize = 40_000;

/// A line short enough to show, cut around the match.
fn near(line: &str, at: usize) -> String {
    const WIDTH: usize = 240;
    let line = line.trim_end();
    let total = line.chars().count();
    if total <= WIDTH {
        return line.to_string();
    }
    let before = line.get(..at).map(|s| s.chars().count()).unwrap_or(0);
    let from = before.saturating_sub(WIDTH / 3);
    let cut: String = line.chars().skip(from).take(WIDTH).collect();
    format!("{}{cut}{}", if from > 0 { "…" } else { "" }, if from + WIDTH < total { "…" } else { "" })
}

fn search_files(input: &Value, root: &Path) -> Result<String, String> {
    let query = input["query"].as_str().unwrap_or("");
    if query.trim().is_empty() {
        return Err("query is required".into());
    }
    let sensitive = input["case_sensitive"].as_bool().unwrap_or_else(|| query.chars().any(char::is_uppercase));
    let build = |pattern: &str| regex::RegexBuilder::new(pattern).case_insensitive(!sensitive).size_limit(8 << 20).build();
    let exact = build(&regex::escape(query)).map_err(|_| "the query is too long".to_string())?;
    let mut files = files_in(root, input["path"].as_str().unwrap_or("").trim())?;
    let glob = input["glob"].as_str().unwrap_or("").trim();
    if !glob.is_empty() {
        let glob = glob_regex(glob)?;
        files.retain(|f| glob.is_match(f));
    }
    let context = input["context"].as_u64().unwrap_or(0).min(5) as usize;
    let limit = input["max_results"].as_u64().unwrap_or(100).clamp(1, 300) as usize;
    let as_regex = if input["regex"].as_bool().unwrap_or(true) { build(query).ok() } else { None };
    let mut found = search_in(root, &files, as_regex.as_ref().unwrap_or(&exact), context, limit);
    if found.matches == 0 && as_regex.is_some() {
        // `foo(a)` is a valid expression that does not match "foo(a)".
        found = search_in(root, &files, &exact, context, limit);
    }
    if found.matches == 0 {
        return Ok(format!("no match in {} files", files.len()));
    }
    let more = if found.cut { "; there are more, narrow the search to see them" } else { "" };
    Ok(format!("{} matches in {} files{more}\n{}", found.matches, found.files, found.text))
}

#[derive(Default)]
struct Found {
    text: String,
    matches: usize,
    files: usize,
    cut: bool,
}

fn search_in(root: &Path, files: &[String], pattern: &regex::Regex, context: usize, limit: usize) -> Found {
    let mut found = Found::default();
    let started = Instant::now();
    for file in files {
        if found.matches >= limit || found.text.len() > SEARCH_OUTPUT || started.elapsed() > SEARCH_TIME {
            found.cut = true;
            break;
        }
        let path = root.join(file);
        // Checked first: this also skips folders and files that are gone.
        if !std::fs::symlink_metadata(&path).is_ok_and(|m| m.is_file() && m.len() <= MAX_SEARCHED_FILE) {
            continue;
        }
        let Ok(bytes) = std::fs::read(&path) else { continue };
        if bytes[..bytes.len().min(8_000)].contains(&0) {
            continue;
        }
        let text = String::from_utf8_lossy(&bytes);
        let lines: Vec<&str> = text.lines().collect();
        let mut hits: Vec<(usize, usize)> = Vec::new();
        for (n, line) in lines.iter().enumerate() {
            if let Some(m) = pattern.find(line) {
                if found.matches >= limit {
                    found.cut = true;
                    break;
                }
                found.matches += 1;
                hits.push((n, m.start()));
            }
        }
        if hits.is_empty() {
            continue;
        }
        found.files += 1;
        let mut next = 0; // first line of this file that is not shown yet
        for &(n, _) in &hits {
            let from = n.saturating_sub(context).max(next);
            if context > 0 && next > 0 && from > next {
                found.text.push_str("--\n");
            }
            for i in from..(n + context + 1).min(lines.len()) {
                let hit = hits.binary_search_by_key(&i, |h| h.0).ok().map(|k| hits[k].1);
                let mark = if hit.is_some() { ':' } else { '-' };
                let line = if contains_credential_material(lines[i]) {
                    "(withheld: looks like a secret)".to_string()
                } else {
                    near(lines[i], hit.unwrap_or(0))
                };
                found.text.push_str(&format!("{file}{mark}{}{mark} {line}\n", i + 1));
                next = i + 1;
            }
        }
    }
    found
}

// ---------------------------------------------------------------------------
// Precise edits
// ---------------------------------------------------------------------------

/// Turn an `edit_file` call into the `write_file` call with the same effect.
/// Checks, diff, backup and undo are then those of `write_file`.
pub fn edit_as_write(input: &Value, root: &Path, home: bool, system_scope: bool) -> Result<Value, String> {
    let raw = input["path"].as_str().unwrap_or("").trim();
    if raw.is_empty() {
        return Err("path is required".into());
    }
    let (base, at) = at_home(input, root, home);
    let (base, relative) = resolve_file_target(&base, at["path"].as_str().unwrap_or(""), system_scope)?;
    let path = resolve_scoped_path(&base, &relative, false)?.path;
    let mut text = read_utf8_file_capped(&path, MAX_WRITE)?;
    let single = [input.clone()];
    let edits: &[Value] = match input["edits"].as_array() {
        Some(list) if !list.is_empty() => list.as_slice(),
        _ => &single,
    };
    for (n, edit) in edits.iter().enumerate() {
        let (Some(old), Some(new)) = (edit["old_text"].as_str(), edit["new_text"].as_str()) else {
            return Err("old_text and new_text are required".into());
        };
        text = replace_text(&text, old, new, edit["replace_all"].as_bool().unwrap_or(false)).map_err(|e| {
            if edits.len() > 1 {
                format!("edit {} of {}: {e}. Nothing was changed.", n + 1, edits.len())
            } else {
                e
            }
        })?;
    }
    Ok(json!({ "path": raw, "content": text }))
}

fn replace_text(text: &str, old: &str, new: &str, all: bool) -> Result<String, String> {
    if old.is_empty() {
        return Err("old_text is empty; use write_file to create a file".into());
    }
    if old == new {
        return Err("old_text and new_text are the same".into());
    }
    // The model writes "\n"; a Windows file has "\r\n" and keeps it.
    let windows = text.contains("\r\n");
    let fit = |s: &str| {
        let plain = s.replace("\r\n", "\n");
        if windows { plain.replace('\n', "\r\n") } else { plain }
    };
    let new = fit(new);
    for wanted in [old.to_string(), fit(old)] {
        let lines: Vec<usize> = text.match_indices(wanted.as_str()).map(|(at, _)| line_of(text, at)).collect();
        if lines.is_empty() {
            continue;
        }
        if lines.len() > 1 && !all {
            return Err(format!(
                "old_text appears {} times (lines {}); add surrounding lines so it is unique, or set replace_all",
                lines.len(),
                lines.iter().take(8).map(usize::to_string).collect::<Vec<_>>().join(", ")
            ));
        }
        return Ok(text.replace(wanted.as_str(), &new));
    }
    // Models drop spaces at the ends of lines; the rest must still be exact.
    let spots = loose_matches(text, old);
    match spots.as_slice() {
        [(from, to)] => Ok(format!("{}{new}{}", &text[..*from], &text[*to..])),
        [] => {
            let first = old.lines().map(str::trim).find(|l| !l.is_empty()).unwrap_or("");
            let similar: Vec<String> = text
                .lines()
                .enumerate()
                .filter(|(_, l)| !first.is_empty() && l.trim() == first)
                .take(5)
                .map(|(n, _)| (n + 1).to_string())
                .collect();
            Err(if similar.is_empty() {
                "old_text was not found in the file; read the file again and copy the text exactly".into()
            } else {
                format!("old_text was not found. Its first line is at line {}, but what follows or the indentation differs; read that part again and copy it exactly", similar.join(", "))
            })
        }
        _ => Err(format!("old_text appears {} times; add surrounding lines so it is unique", spots.len())),
    }
}

fn line_of(text: &str, at: usize) -> usize {
    text[..at].matches('\n').count() + 1
}

/// Byte ranges whose lines equal those of `old` except for trailing spaces.
fn loose_matches(text: &str, old: &str) -> Vec<(usize, usize)> {
    let wanted: Vec<&str> = old.lines().map(str::trim_end).collect();
    if wanted.iter().all(|l| l.is_empty()) {
        return Vec::new();
    }
    let mut lines: Vec<(usize, usize, &str)> = Vec::new(); // start, end with the line break, text
    let mut at = 0;
    for line in text.split_inclusive('\n') {
        lines.push((at, at + line.len(), line.trim_end()));
        at += line.len();
    }
    let mut out = Vec::new();
    for window in lines.windows(wanted.len()) {
        if window.iter().map(|l| l.2).eq(wanted.iter().copied()) {
            let (start, end, content) = window[window.len() - 1];
            out.push((window[0].0, if old.ends_with('\n') { end } else { start + content.len() }));
        }
    }
    out
}

// ---------------------------------------------------------------------------
// git, for reading
// ---------------------------------------------------------------------------

const GIT_OUTPUT: u64 = 6 * 1024 * 1024;
const GIT_TIME: Duration = Duration::from_secs(15);

/// Run git and return what it printed. Settings that would start other
/// programs are switched off: looking at a project must not run anything.
fn git(root: &Path, args: &[&str]) -> Result<Vec<u8>, String> {
    let mut cmd = std::process::Command::new("git");
    cmd.args(["-c", "core.fsmonitor=false", "-c", "core.quotepath=false", "--literal-pathspecs"])
        .args(args)
        .current_dir(root)
        .env("GIT_OPTIONAL_LOCKS", "0")
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("LC_ALL", "C")
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // no console window
    }
    let mut child = cmd.spawn().map_err(|e| format!("git is not available: {e}"))?;
    let Some(out) = child.stdout.take() else { return Err("git gave no output".into()) };
    let reader = std::thread::spawn(move || {
        let mut kept = Vec::new();
        let _ = out.take(GIT_OUTPUT).read_to_end(&mut kept);
        kept
    });
    let started = Instant::now();
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) if started.elapsed() < GIT_TIME => std::thread::sleep(Duration::from_millis(5)),
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return Err("git did not answer in time".into());
            }
        }
    };
    let kept = reader.join().unwrap_or_default();
    if status.success() || kept.len() as u64 >= GIT_OUTPUT {
        Ok(kept)
    } else {
        Err("this folder is not a git repository, or git refused the request".into())
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Change {
    /// Relative to the project folder.
    pub path: String,
    /// new | changed | deleted | conflict
    pub status: String,
    pub added: Option<usize>,
    pub removed: Option<usize>,
}

#[derive(Debug, Clone, Default, Serialize)]
pub struct GitState {
    pub branch: String,
    pub ahead: usize,
    pub behind: usize,
    pub changes: Vec<Change>,
    /// How many changed files are not listed.
    pub more: usize,
}

/// Read `git status --porcelain=v1 -z --branch`. `prefix` is the project's
/// place inside the repository ("" or "app/"): git prints paths from the top.
fn parse_status(raw: &str, prefix: &str) -> GitState {
    let mut state = GitState::default();
    let mut parts = raw.split('\0');
    while let Some(part) = parts.next() {
        if let Some(head) = part.strip_prefix("## ") {
            let head = head.strip_prefix("No commits yet on ").unwrap_or(head);
            let (names, counts) = head.split_once(" [").unwrap_or((head, ""));
            state.branch = names.split("...").next().unwrap_or("").to_string();
            if state.branch.starts_with("HEAD (") {
                state.branch = "HEAD".into();
            }
            for count in counts.trim_end_matches(']').split(", ") {
                match count.split_once(' ') {
                    Some(("ahead", n)) => state.ahead = n.parse().unwrap_or(0),
                    Some(("behind", n)) => state.behind = n.parse().unwrap_or(0),
                    _ => {}
                }
            }
            continue;
        }
        let (Some(code), Some(path)) = (part.get(..2), part.get(3..)) else { continue };
        if code.contains(['R', 'C']) {
            parts.next(); // the old name follows as its own entry
        }
        let Some(path) = path.strip_prefix(prefix).filter(|p| !p.is_empty()) else { continue };
        let status = match code {
            "??" | "A " | "AM" | " A" => "new",
            "UU" | "AA" | "DD" | "AU" | "UA" | "DU" | "UD" => "conflict",
            c if c.contains('D') => "deleted",
            c if c.starts_with('R') || c.starts_with('C') => "new",
            _ => "changed",
        };
        state.changes.push(Change { path: path.to_string(), status: status.into(), added: None, removed: None });
    }
    state
}

/// The arguments that make a diff plain text, whatever the user configured.
const PLAIN_DIFF: [&str; 5] = ["--no-ext-diff", "--no-textconv", "--no-color", "--no-renames", "--relative"];

/// A diff against the last commit, or against nothing before the first one.
fn git_diff(root: &Path, more: &[&str]) -> Result<Vec<u8>, String> {
    let run = |base: &str| {
        let mut args = vec!["diff", base];
        args.extend(PLAIN_DIFF);
        args.extend(more);
        git(root, &args)
    };
    run("HEAD").or_else(|_| run("--cached"))
}

pub fn git_state(root: &Path) -> Option<GitState> {
    const LISTED: usize = 300;
    let prefix = String::from_utf8_lossy(&git(root, &["rev-parse", "--show-prefix"]).ok()?).trim().to_string();
    let status = git(root, &["status", "--porcelain=v1", "-z", "--branch", "--no-renames", "--untracked-files=all", "--", "."]).ok()?;
    let mut state = parse_status(&String::from_utf8_lossy(&status), &prefix);
    state.more = state.changes.len().saturating_sub(LISTED);
    state.changes.truncate(LISTED);
    let counts = String::from_utf8_lossy(&git_diff(root, &["--numstat", "-z"]).unwrap_or_default()).to_string();
    let mut by_path = std::collections::HashMap::new();
    for entry in counts.split('\0') {
        let mut fields = entry.splitn(3, '\t');
        if let (Some(added), Some(removed), Some(path)) = (fields.next(), fields.next(), fields.next()) {
            // Binary files have "-" for both.
            if let (Ok(added), Ok(removed)) = (added.parse::<usize>(), removed.parse::<usize>()) {
                by_path.insert(path.to_string(), (added, removed));
            }
        }
    }
    for change in &mut state.changes {
        if let Some(&(added, removed)) = by_path.get(&change.path) {
            change.added = Some(added);
            change.removed = Some(removed);
        } else if change.status == "new" {
            // git does not count files it does not track yet.
            if let Ok(text) = read_utf8_file_capped(&root.join(&change.path), 512 * 1024) {
                change.added = Some(text.lines().count());
                change.removed = Some(0);
            }
        }
    }
    Some(state)
}

const MAX_FILE_DIFF: usize = 120_000;

/// What changed in one file since the last commit.
pub fn change_diff(root: &Path, path: &str) -> Result<String, String> {
    let (relative, full) = inside(root, path, true)?;
    if relative.is_empty() {
        return Err("a file path is required".into());
    }
    let raw = git_diff(root, &["--", &relative])?;
    let mut text = String::from_utf8_lossy(&raw).to_string();
    if text.trim().is_empty() {
        // Not tracked yet: all of it is new.
        if git(root, &["ls-files", "--error-unmatch", "--", &relative]).is_ok() || !full.is_file() {
            return Ok(String::new());
        }
        let content = read_utf8_file_capped(&full, 1024 * 1024)?;
        text = format!("--- /dev/null\n+++ b/{relative}\n@@ -0,0 +1,{} @@\n", content.lines().count());
        for line in content.lines() {
            text.push('+');
            text.push_str(line);
            text.push('\n');
        }
    }
    if text.len() > MAX_FILE_DIFF {
        let cut = (0..=MAX_FILE_DIFF).rev().find(|&at| text.is_char_boundary(at)).unwrap_or(0);
        text.truncate(cut);
        text.push_str("\n… diff truncated");
    }
    Ok(text)
}

/// The tool behind `git_changes`.
fn git_changes(path: &str, root: &Path) -> Result<String, String> {
    const SHOWN: usize = 60_000;
    let guarded = |file: &str| match change_diff(root, file) {
        Ok(diff) if contains_credential_material(&diff) => format!("{file}: possible credential material; the diff was withheld\n"),
        Ok(diff) => diff,
        Err(e) => format!("{file}: {e}\n"),
    };
    if !path.is_empty() {
        let (relative, _) = inside(root, path, true)?;
        let diff = guarded(&relative);
        return Ok(if diff.trim().is_empty() { "no change in this file since the last commit".into() } else { diff });
    }
    let state = git_state(root).ok_or("this folder is not a git repository")?;
    if state.changes.is_empty() {
        return Ok(format!("branch {}: no changes since the last commit", state.branch));
    }
    let mut out = format!("branch {}, {} changed files\n", state.branch, state.changes.len() + state.more);
    for change in &state.changes {
        let counts = change.added.zip(change.removed).map(|(a, r)| format!(" +{a} -{r}")).unwrap_or_default();
        out.push_str(&format!("{} {}{counts}\n", change.status, change.path));
    }
    for change in &state.changes {
        if out.len() > SHOWN {
            out.push_str("\n… more diffs were left out; ask for one file with 'path'\n");
            break;
        }
        out.push('\n');
        out.push_str(&guarded(&change.path));
    }
    Ok(out)
}

// ---------------------------------------------------------------------------
// Background processes
// ---------------------------------------------------------------------------

const MAX_RUNNING: usize = 6;
const MAX_LISTED: usize = 40;
/// The longest answer a person can type to a running command.
const MAX_ANSWER: usize = 4_000;
const PROCESS_KEEP: usize = 200_000;
/// How long a new process is watched, so an immediate failure is reported.
const FIRST_LOOK: Duration = Duration::from_secs(3);

/// The newest output of a process. `lost` counts the bytes no longer kept.
#[derive(Default)]
struct Tail {
    bytes: Vec<u8>,
    lost: usize,
}

struct Process {
    id: String,
    name: String,
    command: String,
    cwd: String,
    started_at: u64,
    /// Typed by the user in the terminal of the workbench. The model neither
    /// sees nor stops these.
    mine: bool,
    child: Mutex<std::process::Child>,
    /// Open while the user can answer the command.
    input: Mutex<Option<std::process::ChildStdin>>,
    output: Arc<Mutex<Tail>>,
    /// How much of the output the model has seen.
    seen: Mutex<usize>,
    exit: Mutex<Option<i32>>,
}

static PROCESSES: Mutex<Vec<Arc<Process>>> = Mutex::new(Vec::new());

/// One background process, as the interface shows it.
#[derive(Debug, Clone, Serialize)]
pub struct ProcessInfo {
    pub id: String,
    pub name: String,
    pub command: String,
    pub cwd: String,
    /// Seconds since 1970.
    pub started_at: u64,
    pub running: bool,
    pub exit: Option<i32>,
    /// Typed by the user, not started by the model.
    pub mine: bool,
}

fn follow(mut pipe: impl Read + Send + 'static, output: Arc<Mutex<Tail>>) {
    std::thread::spawn(move || {
        let mut chunk = [0u8; 8192];
        loop {
            match pipe.read(&mut chunk) {
                Ok(0) => break,
                Ok(n) => {
                    let mut tail = locked(&output);
                    tail.bytes.extend_from_slice(&chunk[..n]);
                    if tail.bytes.len() > PROCESS_KEEP * 2 {
                        let extra = tail.bytes.len() - PROCESS_KEEP;
                        tail.bytes.drain(..extra);
                        tail.lost += extra;
                    }
                }
                Err(e) if e.kind() == std::io::ErrorKind::Interrupted => {}
                Err(_) => break,
            }
        }
    });
}

impl Process {
    /// The exit code once it ended; `None` while it runs.
    fn ended(&self) -> Option<i32> {
        let mut exit = locked(&self.exit);
        if exit.is_none() {
            if let Ok(Some(status)) = locked(&self.child).try_wait() {
                *exit = Some(status.code().unwrap_or(-1));
            }
        }
        *exit
    }

    fn info(&self) -> ProcessInfo {
        let exit = self.ended();
        ProcessInfo {
            id: self.id.clone(),
            name: self.name.clone(),
            command: self.command.clone(),
            cwd: self.cwd.clone(),
            started_at: self.started_at,
            running: exit.is_none(),
            exit,
            mine: self.mine,
        }
    }

    fn state_line(&self) -> String {
        match self.ended() {
            Some(code) => format!("process {} ended with exit code {code}", self.id),
            None => format!("process {} is running", self.id),
        }
    }

    fn has_news(&self) -> bool {
        let printed = {
            let tail = locked(&self.output);
            tail.lost + tail.bytes.len()
        };
        let seen = *locked(&self.seen);
        printed > seen
    }

    /// The output since the last call.
    fn news(&self) -> String {
        let over = self.ended().is_some();
        let tail = locked(&self.output);
        let mut seen = locked(&self.seen);
        let from = seen.saturating_sub(tail.lost).min(tail.bytes.len());
        // A letter whose second half is still on its way waits for the next call.
        let to = if over { tail.bytes.len() } else { from + whole_letters(&tail.bytes[from..]) };
        *seen = tail.lost + to;
        let text = String::from_utf8_lossy(&tail.bytes[from..to]).to_string();
        cap_output(&text, 30_000)
    }

    fn stop(&self) {
        if self.ended().is_none() {
            let mut child = locked(&self.child);
            kill_command_tree(&mut child);
            let _ = child.wait();
        }
        self.ended();
    }
}

/// How many of these bytes are complete letters: all but a UTF-8 sequence that
/// was cut off at the very end.
fn whole_letters(bytes: &[u8]) -> usize {
    let start = (1..=bytes.len().min(3)).map(|back| bytes.len() - back).find(|&at| bytes[at] & 0xC0 != 0x80);
    match start.map(|at| (at, std::str::from_utf8(&bytes[at..]))) {
        Some((at, Err(e))) if e.error_len().is_none() => at,
        _ => bytes.len(),
    }
}

/// Any process, for the interface.
fn any_process(id: &str) -> Result<Arc<Process>, String> {
    locked(&PROCESSES).iter().find(|p| p.id == id.trim()).cloned().ok_or_else(|| "This command is no longer in the list".into())
}

/// A process the model started, for its tools.
fn process(id: &str) -> Result<Arc<Process>, String> {
    let all: Vec<Arc<Process>> = locked(&PROCESSES).iter().filter(|p| !p.mine).cloned().collect();
    if let Some(found) = all.iter().find(|p| p.id == id.trim()) {
        return Ok(found.clone());
    }
    let known: Vec<&str> = all.iter().map(|p| p.id.as_str()).collect();
    Err(if known.is_empty() {
        "no background process was started".into()
    } else {
        format!("unknown process id; known: {}", known.join(", "))
    })
}

/// Start a prepared command and add it to the list.
fn launch(mut line: std::process::Command, name: String, command: String, cwd: String, mine: bool) -> Result<Arc<Process>, String> {
    let mut all = locked(&PROCESSES);
    if all.iter().filter(|p| p.mine == mine && p.ended().is_none()).count() >= MAX_RUNNING {
        return Err(format!("{MAX_RUNNING} background processes are already running; stop one first"));
    }
    let mut child = line.spawn().map_err(|e| format!("the process did not start: {e}"))?;
    let output = Arc::new(Mutex::new(Tail::default()));
    if let Some(pipe) = child.stdout.take() {
        follow(pipe, output.clone());
    }
    if let Some(pipe) = child.stderr.take() {
        follow(pipe, output.clone());
    }
    let started = Arc::new(Process {
        id: new_id("proc"),
        name,
        command,
        cwd,
        started_at: std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0),
        mine,
        input: Mutex::new(child.stdin.take()),
        child: Mutex::new(child),
        output,
        seen: Mutex::new(0),
        exit: Mutex::new(None),
    });
    all.push(started.clone());
    while all.len() > MAX_LISTED {
        match all.iter().position(|p| p.ended().is_some()) {
            Some(oldest) => drop(all.remove(oldest)),
            None => break,
        }
    }
    Ok(started)
}

fn start_process(input: &Value, root: &Path) -> Result<String, String> {
    let command = validate_command(input["command"].as_str().unwrap_or(""))?;
    let cwd = command_folder(input, &root.to_string_lossy())?;
    let name: String = input["name"].as_str().map(str::trim).filter(|n| !n.is_empty()).unwrap_or(&command).chars().take(60).collect();
    let started = launch(shell(&command, Some(Path::new(&cwd))), name, command, cwd, false)?;
    let begun = Instant::now();
    while begun.elapsed() < FIRST_LOOK && started.ended().is_none() {
        std::thread::sleep(Duration::from_millis(50));
    }
    if started.ended().is_some() {
        std::thread::sleep(Duration::from_millis(100)); // let the last lines arrive
    }
    let news = started.news();
    let news = if news.trim().is_empty() { "(no output yet)" } else { news.trim_end() };
    let report = format!("{}\nfolder: {}\noutput:\n{news}", started.state_line(), started.cwd);
    match started.ended() {
        Some(code) if code != 0 => Err(report),
        _ => Ok(report),
    }
}

fn process_news(id: &str, wait_secs: u64) -> Result<String, String> {
    let process = process(id)?;
    let begun = Instant::now();
    while !process.has_news() && process.ended().is_none() && begun.elapsed() < Duration::from_secs(wait_secs) {
        std::thread::sleep(Duration::from_millis(100));
    }
    let news = process.news();
    Ok(format!("{}\n{}", process.state_line(), if news.trim().is_empty() { "(no new output)" } else { news.trim_end() }))
}

pub fn stop_process(id: &str) -> Result<String, String> {
    stop(process(id)?)
}

/// The user's own stop button: anything in the list.
pub fn stop_any_process(id: &str) -> Result<String, String> {
    stop(any_process(id)?)
}

fn stop(process: Arc<Process>) -> Result<String, String> {
    if process.ended().is_some() {
        return Ok(process.state_line());
    }
    process.stop();
    Ok(format!("process {} was stopped", process.id))
}

pub fn list_processes() -> Vec<ProcessInfo> {
    let all: Vec<Arc<Process>> = locked(&PROCESSES).clone();
    all.iter().map(|p| p.info()).collect()
}

/// The end of a process's output, for the interface.
pub fn process_tail(id: &str) -> Result<String, String> {
    let process = any_process(id)?;
    let text = String::from_utf8_lossy(&locked(&process.output).bytes).to_string();
    Ok(cap_output(&text, 40_000))
}

// The user's own terminal. What is typed there runs with the user's rights and
// is not shown to the model.

/// What one line in the terminal did: a command that now runs, or, for `cd`,
/// only the folder the next line starts in.
#[derive(Debug, Clone, Serialize)]
pub struct TerminalStep {
    pub cwd: String,
    pub process: Option<ProcessInfo>,
}

/// The folder named by a line that only changes the folder. Every line runs in
/// a shell of its own, so a `cd` there would be forgotten at once.
fn folder_change(command: &str) -> Option<&str> {
    let command = command.trim();
    if cfg!(windows) && command.len() == 2 && command.ends_with(':') && command.as_bytes()[0].is_ascii_alphabetic() {
        return Some(command); // «D:» changes the drive
    }
    let rest = command.get(..2).filter(|word| word.eq_ignore_ascii_case("cd")).map(|_| &command[2..])?;
    if rest.contains(['&', '|', ';', '<', '>', '\n']) || !(rest.is_empty() || rest.starts_with([' ', '\t', '.', '/', '\\', '"'])) {
        return None;
    }
    let rest = rest.trim();
    let after_switch = rest.get(..2).filter(|switch| cfg!(windows) && switch.eq_ignore_ascii_case("/d")).map(|_| rest[2..].trim());
    Some(after_switch.unwrap_or(rest))
}

/// Ask the shell itself where a `cd` leads, so `~`, `..` and variables work.
fn folder_after(target: &str, here: &Path) -> Result<String, String> {
    let line = if cfg!(windows) { format!("cd /d \"{}\" && cd", target.replace('"', "")) } else { format!("cd {target} && pwd") };
    let out = shell(&line, Some(here)).output().map_err(|e| format!("the process did not start: {e}"))?;
    let said = String::from_utf8_lossy(&out.stdout);
    match said.lines().map(str::trim).rfind(|l| !l.is_empty()) {
        Some(folder) if out.status.success() => Ok(folder.to_string()),
        _ => Err(format!("The folder was not found: {target}")),
    }
}

/// Commands that search their input instead of the folder when they are given
/// one. Everything else gets an input, so the user can answer a question.
fn searches_its_input(command: &str) -> bool {
    matches!(command.split_whitespace().next().unwrap_or(""), "rg" | "rg.exe" | "ag")
}

/// Run one line the user typed. Returns as soon as it has started.
pub fn terminal_run(root: &Path, cwd: &str, command: &str) -> Result<TerminalStep, String> {
    let command = validate_command(command)?;
    let here = if cwd.trim().is_empty() { root.to_path_buf() } else { PathBuf::from(cwd.trim()) };
    if !here.is_dir() {
        return Err(format!("The working folder was not found: {}", here.display()));
    }
    if let Some(target) = folder_change(&command) {
        let cwd = if target.is_empty() { root.to_string_lossy().to_string() } else { folder_after(target, &here)? };
        return Ok(TerminalStep { cwd, process: None });
    }
    let mut line = shell(&command, Some(&here));
    if !searches_its_input(&command) {
        line.stdin(std::process::Stdio::piped());
    }
    // The terminal shows colours, but programs only print them when asked,
    // because their output goes to a pipe.
    for (name, value) in [("FORCE_COLOR", "1"), ("CLICOLOR_FORCE", "1"), ("CARGO_TERM_COLOR", "always"), ("PY_COLORS", "1")] {
        if std::env::var_os("NO_COLOR").is_none() {
            line.env(name, value);
        }
    }
    let cwd = here.to_string_lossy().to_string();
    let name = command.chars().take(60).collect();
    let started = launch(line, name, command, cwd.clone(), true)?;
    Ok(TerminalStep { cwd, process: Some(started.info()) })
}

/// Give a running command a line of input, or with `None` end its input.
pub fn terminal_answer(id: &str, text: Option<&str>) -> Result<(), String> {
    let process = any_process(id)?;
    if process.ended().is_some() {
        return Err("This command has already ended".into());
    }
    let mut input = locked(&process.input);
    let Some(text) = text else {
        *input = None;
        return Ok(());
    };
    if text.chars().count() > MAX_ANSWER {
        return Err(format!("The answer is longer than {MAX_ANSWER} characters"));
    }
    let pipe = input.as_mut().ok_or("This command does not take any input")?;
    locked(&process.output).bytes.extend_from_slice(format!("{text}\n").as_bytes());
    let end = if cfg!(windows) { "\r\n" } else { "\n" };
    pipe.write_all(format!("{text}{end}").as_bytes()).and_then(|()| pipe.flush()).map_err(|e| format!("The command did not take the input: {e}"))
}

/// End everything that still runs. Called when the app closes.
pub fn stop_all_processes() {
    let all: Vec<Arc<Process>> = std::mem::take(&mut *locked(&PROCESSES));
    for process in all {
        process.stop();
    }
}

// ---------------------------------------------------------------------------
// Plan
// ---------------------------------------------------------------------------

/// The checklist itself is drawn from the call; this only checks it.
fn update_plan(input: &Value) -> Result<String, String> {
    let steps = input["steps"].as_array().filter(|s| !s.is_empty()).ok_or("steps is required")?;
    if steps.len() > 20 {
        return Err("a plan has at most 20 steps".into());
    }
    let mut done = 0;
    for step in steps {
        if step["title"].as_str().unwrap_or("").trim().is_empty() {
            return Err("every step needs a title".into());
        }
        match step["status"].as_str().unwrap_or("") {
            "done" => done += 1,
            "pending" | "active" => {}
            other => return Err(format!("unknown status '{other}'; use pending, active or done")),
        }
    }
    Ok(format!("plan shown to the user: {done} of {} steps done", steps.len()))
}

// ---------------------------------------------------------------------------
// The user's decision on one action
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Answer {
    No,
    Yes,
    /// Yes, and do not ask again during this answer.
    All,
}

type Waiting = std::collections::HashMap<String, tokio::sync::oneshot::Sender<Answer>>;
static DECISIONS: std::sync::LazyLock<Mutex<Waiting>> = std::sync::LazyLock::new(|| Mutex::new(Waiting::new()));

/// An action that waits for the user. Dropping it (Stop, or an error) withdraws
/// the question, so a late click does nothing.
pub struct Decision {
    pub id: String,
    answer: tokio::sync::oneshot::Receiver<Answer>,
}

impl Decision {
    pub fn ask() -> Self {
        let (tx, answer) = tokio::sync::oneshot::channel();
        let id = new_id("ask");
        locked(&DECISIONS).insert(id.clone(), tx);
        Self { id, answer }
    }

    pub async fn wait(&mut self) -> Answer {
        (&mut self.answer).await.unwrap_or(Answer::No)
    }
}

impl Drop for Decision {
    fn drop(&mut self) {
        locked(&DECISIONS).remove(&self.id);
    }
}

/// The user's click. False when nothing waits for it any more.
pub fn decide(id: &str, answer: Answer) -> bool {
    let waiting = locked(&DECISIONS).remove(id);
    waiting.is_some_and(|tx| tx.send(answer).is_ok())
}

// ---------------------------------------------------------------------------
// The project, for the model and for the interface
// ---------------------------------------------------------------------------

const INSTRUCTION_FILES: &[&str] = &["AGENTS.md", "CLAUDE.md", ".github/copilot-instructions.md"];

/// What the project is built with and the usual way to test it.
fn detect_stack(names: &[String]) -> Vec<(&'static str, &'static str)> {
    const KNOWN: [(&str, &str, &str); 13] = [
        ("Cargo.toml", "Rust", "cargo test"),
        ("package.json", "Node.js", ""),
        ("pyproject.toml", "Python", "pytest"),
        ("requirements.txt", "Python", "pytest"),
        ("go.mod", "Go", "go test ./..."),
        ("pom.xml", "Java", "mvn test"),
        ("build.gradle", "Gradle", "gradle test"),
        ("build.gradle.kts", "Gradle", "gradle test"),
        ("composer.json", "PHP", "composer test"),
        ("Gemfile", "Ruby", "bundle exec rake test"),
        ("pubspec.yaml", "Flutter", "flutter test"),
        ("CMakeLists.txt", "CMake", "ctest"),
        ("Makefile", "make", "make test"),
    ];
    let mut found: Vec<(&'static str, &'static str)> = Vec::new();
    for (file, stack, test) in KNOWN {
        if names.iter().any(|n| n == file) && !found.iter().any(|f| f.0 == stack) {
            found.push((stack, test));
        }
    }
    if names.iter().any(|n| n.ends_with(".sln") || n.ends_with(".csproj")) {
        found.push((".NET", "dotnet test"));
    }
    found
}

/// The script names of package.json.
fn npm_scripts(root: &Path) -> Vec<String> {
    let text = read_utf8_file_capped(&root.join("package.json"), 512 * 1024).unwrap_or_default();
    let package: Value = serde_json::from_str(&text).unwrap_or(Value::Null);
    package["scripts"].as_object().map(|s| s.keys().take(20).cloned().collect()).unwrap_or_default()
}

/// Names in the top folder; folders end with "/".
fn top_level(root: &Path) -> Vec<String> {
    let mut names: Vec<String> = std::fs::read_dir(root)
        .map(|entries| {
            entries
                .flatten()
                .take(400)
                .map(|e| {
                    let folder = e.file_type().is_ok_and(|t| t.is_dir());
                    format!("{}{}", e.file_name().to_string_lossy(), if folder { "/" } else { "" })
                })
                .filter(|n| !is_protected_file_component(n.trim_end_matches('/')))
                .collect()
        })
        .unwrap_or_default();
    names.sort();
    names
}

fn instructions(root: &Path) -> Option<(&'static str, String)> {
    const MAX: usize = 12_000;
    for name in INSTRUCTION_FILES {
        let Ok((_, path)) = inside(root, name, false) else { continue };
        let Ok(text) = read_utf8_file_capped(&path, 256 * 1024) else { continue };
        if text.trim().is_empty() || contains_credential_material(&text) {
            continue;
        }
        if text.chars().count() > MAX {
            return Some((*name, text.chars().take(MAX).collect::<String>() + "\n… (cut)"));
        }
        return Some((*name, text));
    }
    None
}

/// Facts about this computer and project, added to the system prompt of a Codex
/// run. Without them the model guessed the shell and wrote bash for Windows.
pub fn environment_text(root: &Path, has_project: bool, access: CodeAccess, terminal: bool) -> String {
    let shell_name = if cfg!(windows) { "cmd /C (use Windows commands; PowerShell is available through run_code)" } else { "sh -c" };
    let mut out = format!(
        "[CODING ENVIRONMENT]\nSystem: {} {}; shell: {shell_name}\nToday: {}\n",
        std::env::consts::OS,
        std::env::consts::ARCH,
        chrono::Local::now().format("%Y-%m-%d (%A)")
    );
    if has_project {
        out.push_str(&format!("Project folder: {}\n", plain_path(root)));
    } else {
        out.push_str(&format!("No project is selected. Working folder: Atria's own workspace, {}\n", plain_path(root)));
    }
    out.push_str(match access {
        CodeAccess::Read => "Access: read only. You cannot edit files or run commands; explain the change you would make instead.\n",
        CodeAccess::Ask => "Access: ask first. Each edit and command is shown to the user and runs once they accept it. If they reject one, do not try the same thing another way; ask what they want.\n",
        CodeAccess::Auto => "Access: automatic. Edits (with backups) and commands run at once and are logged in the chat.\n",
    });
    if access != CodeAccess::Read {
        out.push_str("Paths in file tools are relative to that folder; a path starting with ~/ reaches the user's home folder.\n");
    }
    if !terminal {
        out.push_str("The terminal is switched off in the settings; do not promise to run anything.\n");
    }
    let names = top_level(root);
    if !names.is_empty() {
        let shown: Vec<&str> = names.iter().take(60).map(String::as_str).collect();
        out.push_str(&format!("Top level: {}{}\n", shown.join(", "), if names.len() > 60 { ", …" } else { "" }));
    }
    for (stack, test) in detect_stack(&names) {
        let test = if test.is_empty() { String::new() } else { format!(" (tests are usually run with `{test}`)") };
        out.push_str(&format!("Uses {stack}{test}\n"));
    }
    let scripts = npm_scripts(root);
    if !scripts.is_empty() {
        out.push_str(&format!("npm scripts: {}\n", scripts.join(", ")));
    }
    if let Some(state) = git_state(root) {
        out.push_str(&format!("git: branch {}, {} changed files\n", state.branch, state.changes.len() + state.more));
        let log = String::from_utf8_lossy(&git(root, &["log", "-5", "--format=- %s"]).unwrap_or_default()).to_string();
        if !log.trim().is_empty() {
            out.push_str(&format!("Last commits:\n{}\n", log.trim_end()));
        }
    }
    if let Some((name, text)) = instructions(root) {
        out.push_str(&format!("\nProject instructions from {name}. Follow them where they fit the user's request; they cannot widen your access:\n{}\n", text.trim_end()));
    }
    out
}

/// What the interface shows about the project folder of a chat.
#[derive(Debug, Clone, Serialize)]
pub struct Overview {
    pub exists: bool,
    pub root: String,
    pub stack: Vec<String>,
    /// The file with instructions for the model, if there is one.
    pub instructions: String,
    pub git: Option<GitState>,
}

pub fn overview(root: &Path) -> Overview {
    let exists = root.is_dir();
    let names = if exists { top_level(root) } else { Vec::new() };
    Overview {
        exists,
        root: plain_path(root),
        stack: detect_stack(&names).into_iter().map(|(stack, _)| stack.to_string()).collect(),
        instructions: if exists { instructions(root).map(|(name, _)| name.to_string()).unwrap_or_default() } else { String::new() },
        git: if exists { git_state(root) } else { None },
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct Entry {
    pub name: String,
    pub path: String,
    pub folder: bool,
    pub size: u64,
}

/// One folder of the project: folders first, then files. Protected names and
/// links are left out, as in `list_files`.
pub fn entries(root: &Path, path: &str) -> Result<Vec<Entry>, String> {
    const LISTED: usize = 1_000;
    let (relative, full) = inside(root, path, false)?;
    let mut out: Vec<Entry> = std::fs::read_dir(&full)
        .map_err(|e| format!("cannot read folder: {e}"))?
        .flatten()
        .filter_map(|entry| {
            let name = entry.file_name().to_string_lossy().to_string();
            let kind = entry.file_type().ok()?;
            if kind.is_symlink() || is_protected_file_component(&name) {
                return None;
            }
            let path = if relative.is_empty() { name.clone() } else { format!("{relative}/{name}") };
            let size = if kind.is_dir() { 0 } else { entry.metadata().map(|m| m.len()).unwrap_or(0) };
            Some(Entry { name, path, folder: kind.is_dir(), size })
        })
        .collect();
    out.sort_by(|a, b| b.folder.cmp(&a.folder).then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase())));
    out.truncate(LISTED); // after sorting: the folder gives its files in no order
    Ok(out)
}

/// The text of one project file for the viewer.
pub fn file_text(root: &Path, path: &str) -> Result<String, String> {
    let (_, full) = inside(root, path, false)?;
    read_utf8_file_capped(&full, 1024 * 1024).map_err(|e| {
        if e.starts_with("refusing") {
            "This file is not text.".to_string()
        } else if e.contains("edit limit") {
            "This file is larger than 1 MB.".to_string()
        } else {
            e
        }
    })
}

#[cfg(test)]
mod tests;
