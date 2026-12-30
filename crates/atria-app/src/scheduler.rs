//! v0.18.0: local task scheduler.
//!
//! Jobs persist in `~/.atria/scheduled.json`. A 30-second tick on a
//! dedicated thread fires due jobs. Each firing appends a result line to
//! `~/.atria/scheduled-log.jsonl` and emits the Tauri event
//! `atria:schedule_result` (the frontend mirrors it into the
//! «⏰ زمان‌بندی‌ها» chat). Results written while the app was closed are
//! merged into that chat at boot, so nothing is ever silently lost.
//!
//! A job runs only if the user explicitly saved a scheduler connection
//! (`~/.atria/scheduler-conn.json`, written via the UI; its API key goes
//! to the credential store, never into that file). Otherwise the firing is logged as a visible "app was closed / no connection" entry.

use serde::{Deserialize, Serialize};
use tauri::Emitter;
use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicBool;
use std::sync::{Arc, Mutex, MutexGuard};

pub const SCHEDULED_FILE: &str = "scheduled.json";
pub const LOG_FILE: &str = "scheduled-log.jsonl";
pub const CONN_FILE: &str = "scheduler-conn.json";
const CONN_SECRET_ID: &str = "scheduler-connection";
const TICK_SECS: u64 = 30;

/// Guards every read-change-write of the job file. The scheduler thread and
/// the UI commands both edit it.
static JOBS_LOCK: Mutex<()> = Mutex::new(());

/// Guards the result log: a job may finish while the UI marks older results as read.
static LOG_LOCK: Mutex<()> = Mutex::new(());

pub fn jobs_lock() -> MutexGuard<'static, ()> {
    JOBS_LOCK.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ScheduledJob {
    pub id: String,
    /// Human label shown in the UI and in the chat mirror.
    pub label: String,
    /// Next run, ISO-8601 UTC (e.g. "2026-10-22T14:30:00Z").
    pub next_run: String,
    /// Repeat interval in minutes; 0 = one-shot (deleted after firing).
    #[serde(default)]
    pub every_minutes: u64,
    /// The prompt sent to the model when the job fires.
    pub prompt: String,
    /// Frontend connection id (informational; execution uses the saved
    /// scheduler connection).
    #[serde(default)]
    pub conn_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ScheduleResult {
    pub job_id: String,
    pub label: String,
    /// RFC3339 UTC timestamp of the firing.
    pub ran_at: String,
    pub prompt: String,
    pub output: String,
    pub is_error: bool,
    /// True when the app was closed at fire time (boot-merge case).
    #[serde(default)]
    pub caught_up: bool,
}

/// The connection profile the scheduler may use to run jobs.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SchedulerConn {
    /// Lives in the credential store; always empty in the file on disk.
    #[serde(default)]
    pub api_key: String,
    pub base_url: String,
    pub model: String,
    /// "anthropic" | "openai"
    #[serde(default)]
    pub kind: String,
}

fn jobs_path(root: &Path) -> PathBuf {
    root.join(SCHEDULED_FILE)
}

fn log_path(root: &Path) -> PathBuf {
    root.join(LOG_FILE)
}

fn conn_path(root: &Path) -> PathBuf {
    root.join(CONN_FILE)
}

pub fn load_jobs(root: &Path) -> Vec<ScheduledJob> {
    atria_core::store::read_json(&jobs_path(root)).unwrap_or_default()
}

pub fn save_jobs(root: &Path, jobs: &[ScheduledJob]) -> Result<(), String> {
    let json = serde_json::to_string_pretty(jobs)
        .map_err(|e| format!("serialize jobs failed: {e}"))?;
    atria_core::store::write_atomic(&jobs_path(root), json.as_bytes()).map_err(|e| format!("cannot save jobs: {e}"))
}

pub fn load_conn(root: &Path) -> Option<SchedulerConn> {
    let raw = std::fs::read_to_string(conn_path(root)).ok()?;
    let mut conn: SchedulerConn = serde_json::from_str(&raw).ok()?;
    if conn.api_key.trim().is_empty() {
        conn.api_key = crate::secrets::get(root, CONN_SECRET_ID).ok().flatten().unwrap_or_default();
    } else {
        // Written before v0.30.0 with the key in plain text: move it out.
        let _ = save_conn(root, &conn);
    }
    Some(conn)
}

pub fn save_conn(root: &Path, conn: &SchedulerConn) -> Result<(), String> {
    let key = conn.api_key.trim();
    if key.is_empty() {
        crate::secrets::delete(root, CONN_SECRET_ID)?;
    } else {
        crate::secrets::set(root, CONN_SECRET_ID, key)?;
    }
    let stored = SchedulerConn { api_key: String::new(), ..conn.clone() };
    let json = serde_json::to_string_pretty(&stored).map_err(|e| e.to_string())?;
    atria_core::store::write_atomic(&conn_path(root), json.as_bytes()).map_err(|e| format!("cannot save scheduler connection: {e}"))
}

pub fn clear_conn(root: &Path) {
    let _ = std::fs::remove_file(conn_path(root));
    let _ = crate::secrets::delete(root, CONN_SECRET_ID);
}

pub fn read_log(root: &Path) -> Vec<ScheduleResult> {
    let raw = match std::fs::read_to_string(log_path(root)) {
        Ok(r) => r,
        Err(_) => return Vec::new(),
    };
    raw.lines()
        .filter_map(|l| serde_json::from_str::<ScheduleResult>(l).ok())
        .collect()
}

/// Truncate the log up to (and including) the newest processed `ran_at`.
/// Returns how many lines remain unprocessed.
pub fn ack_log(root: &Path, up_to_ran_at: &str) -> usize {
    let _guard = LOG_LOCK.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    let entries = read_log(root);
    // Compared as times: older versions wrote whole seconds.
    let time = |text: &str| chrono::DateTime::parse_from_rfc3339(text).ok();
    let Some(up_to) = time(up_to_ran_at) else { return entries.len() };
    let idx = entries
        .iter()
        .rposition(|e| time(&e.ran_at).is_none_or(|at| at <= up_to))
        .map(|i| i + 1)
        .unwrap_or(0);
    let rest: Vec<String> = entries[idx..]
        .iter()
        .filter_map(|e| serde_json::to_string(e).ok())
        .collect();
    let joined = rest.join("\n");
    let out = if joined.is_empty() { String::new() } else { joined + "\n" };
    if atria_core::store::write_atomic(&log_path(root), out.as_bytes()).is_ok() {
        rest.len()
    } else {
        entries.len() - idx
    }
}

/// With milliseconds: results are told apart by this time.
fn now_rfc3339() -> String {
    chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true)
}

/// Parse the job's ISO-8601 next_run as a unix timestamp (seconds).
pub fn next_run_epoch(job: &ScheduledJob) -> Option<i64> {
    chrono::DateTime::parse_from_rfc3339(&job.next_run)
        .ok()
        .map(|d| d.timestamp())
        .or_else(|| {
            // Allow naive local-ish "YYYY-MM-DDTHH:MM:SS" as UTC.
            chrono::NaiveDateTime::parse_from_str(&job.next_run, "%Y-%m-%dT%H:%M:%S")
                .ok()
                .map(|d| d.and_utc().timestamp())
        })
}

/// First slot after `now` on the job's own grid (`from` + n·`every_minutes`).
/// Slots missed while the computer was off are skipped: the job runs once to
/// catch up, not once for every slot it missed.
pub fn next_slot(from: i64, every_minutes: u64, now: i64) -> i64 {
    let step = (every_minutes.max(1) as i64).saturating_mul(60);
    let missed = (now - from).max(0) / step;
    from + (missed + 1).saturating_mul(step)
}

fn epoch_to_iso(epoch: i64) -> String {
    chrono::DateTime::from_timestamp(epoch, 0)
        .map(|d| d.to_rfc3339_opts(chrono::SecondsFormat::Secs, true))
        .unwrap_or_else(|| now_rfc3339())
}

/// Run one due job: with a saved connection the prompt goes through the
/// normal (tool-less) agent turn; without one it is logged as a visible
/// miss so the boot-merge shows it.
fn fire_job(root: &Path, job: &ScheduledJob) -> ScheduleResult {
    let ran_at = now_rfc3339();
    let Some(conn) = load_conn(root) else {
        return ScheduleResult {
            job_id: job.id.clone(),
            label: job.label.clone(),
            ran_at,
            prompt: job.prompt.clone(),
            output: "The task was due, but the app was closed or no connection is saved for scheduled tasks. This note moves to the “Schedule results” chat the next time Atria opens.".to_string(),
            is_error: false,
            caught_up: true,
        };
    };
    // A key is not required: local servers (Ollama, LM Studio) run without one,
    // and a remote server that needs it answers with a clear error.
    if conn.base_url.trim().is_empty() {
        return ScheduleResult {
            job_id: job.id.clone(),
            label: job.label.clone(),
            ran_at,
            prompt: job.prompt.clone(),
            output: "The connection for scheduled tasks is not valid (empty base URL), so the task did not run.".to_string(),
            is_error: true,
            caught_up: false,
        };
    }
    // Block the scheduler thread for the turn — it is a dedicated thread,
    // and the bounded agent turn keeps this predictable.
    let cfg = atria_core::ClientConfig {
        api_key: conn.api_key,
        base_url: conn.base_url,
        model: conn.model,
        max_tokens: 2048,
        temperature: 0.4,
        system: "You are Atria, carrying out a short scheduled task for the user. Give a brief, useful answer in the language of the task.".to_string(),
        stream: false,
        tools: false,
        tool_use_enabled: false,
        kind: atria_core::ApiKind::parse(&conn.kind),
        file_tools: false,
        workspace: root.join("workspace").to_string_lossy().to_string(),
        app_data: root.to_string_lossy().to_string(),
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
    let prompt = format!(
        "[Scheduled task: {}] {}\n\nKeep the output short.",
        job.label, job.prompt
    );
    let messages = vec![atria_core::Message {
        role: atria_core::Role::User,
        content: vec![atria_core::Block::Text { text: prompt }],
    }];
    let stop = Arc::new(AtomicBool::new(false));
    let rt = tokio::runtime::Runtime::new().unwrap_or_else(|_| {
        // Fallback: a current-thread runtime still satisfies the agent.
        tokio::runtime::Builder::new_current_thread().enable_all().build().expect("rt")
    });
    let mem_path = root.join("memory.json");
    let block = || {
        let mut mem = atria_core::MemoryStore::open(&mem_path);
        rt.block_on(atria_core::run_agent(&cfg, messages.clone(), &mut mem, stop.clone(), |ev| {
            let _ = ev; // scheduler runs are silent in the UI until the event fires
        }))
    };
    match block() {
        Ok(out) => ScheduleResult {
            job_id: job.id.clone(),
            label: job.label.clone(),
            ran_at,
            prompt: job.prompt.clone(),
            output: if out.final_text.trim().is_empty() {
                "(no output)".to_string()
            } else {
                out.final_text.chars().take(8_000).collect()
            },
            is_error: false,
            caught_up: false,
        },
        Err(e) => ScheduleResult {
            job_id: job.id.clone(),
            label: job.label.clone(),
            ran_at,
            prompt: job.prompt.clone(),
            output: format!("The task failed: {e}"),
            is_error: true,
            caught_up: false,
        },
    }
}

/// Take the due jobs off the list: one-shot jobs are removed, repeating ones
/// move to their next slot. This happens before anything runs, so an edit or
/// delete made during a long run is never overwritten, and a crash midway
/// cannot fire the same job twice.
fn claim_due(root: &Path, now: i64) -> Vec<ScheduledJob> {
    let _guard = jobs_lock();
    let (due, mut rest): (Vec<_>, Vec<_>) = load_jobs(root)
        .into_iter()
        .partition(|job| matches!(next_run_epoch(job), Some(t) if t <= now));
    if due.is_empty() {
        return due;
    }
    for job in &due {
        if job.every_minutes > 0 {
            let from = next_run_epoch(job).unwrap_or(now);
            let mut next = job.clone();
            next.next_run = epoch_to_iso(next_slot(from, job.every_minutes, now));
            rest.push(next);
        }
    }
    // Without the new times on disk the same jobs would fire on every tick.
    if let Err(error) = save_jobs(root, &rest) {
        eprintln!("atria scheduler: {error}");
        return Vec::new();
    }
    due
}

/// One scheduler tick: fire due jobs, persist results, emit the Tauri event.
/// `emit` is called for each fired result (the frontend mirrors it to chat).
pub fn tick(root: &Path, emit: &dyn Fn(ScheduleResult)) {
    for job in claim_due(root, chrono::Utc::now().timestamp()) {
        let result = fire_job(root, &job);
        append_log(root, &result);
        emit(result);
    }
}

fn append_log(root: &Path, result: &ScheduleResult) {
    use std::io::Write as _;
    let _guard = LOG_LOCK.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    let line = serde_json::to_string(result).unwrap_or_default() + "\n";
    let file = std::fs::OpenOptions::new().create(true).append(true).open(log_path(root));
    if let Err(error) = file.and_then(|mut f| f.write_all(line.as_bytes())) {
        eprintln!("atria scheduler: the result was not logged: {error}");
    }
}

/// Spawn the scheduler thread. Returns nothing; the loop is daemon-like.
pub fn spawn(app: tauri::AppHandle) {
    let root = crate::commands::atria_root();
    let _ = std::fs::create_dir_all(&root);
    let _ = load_conn(&root); // moves a plain-text key from older versions out of the file
    std::thread::Builder::new()
        .name("atria-scheduler".into())
        .spawn(move || loop {
            std::thread::sleep(std::time::Duration::from_secs(TICK_SECS));
            tick(
                &root,
                &|r| {
                    let _ = app.emit("atria:schedule_result", &r);
                },
            );
        })
        .expect("scheduler thread");
}

#[cfg(test)]
mod tests {
    use super::{ack_log, append_log, claim_due, load_jobs, next_slot, read_log, save_jobs, ScheduleResult, ScheduledJob};

    fn job(id: &str, next_run: &str, every_minutes: u64) -> ScheduledJob {
        ScheduledJob {
            id: id.into(),
            label: id.into(),
            next_run: next_run.into(),
            every_minutes,
            prompt: "p".into(),
            conn_id: String::new(),
        }
    }

    #[test]
    fn missed_slots_are_skipped_not_replayed() {
        // Hourly from 0; the app was closed for ten and a half hours.
        assert_eq!(next_slot(0, 60, 10 * 3600 + 1800), 11 * 3600);
        assert_eq!(next_slot(0, 60, 0), 3600);
        assert_eq!(next_slot(0, 60, 3600), 7200);
    }

    #[test]
    fn due_jobs_are_claimed_once() {
        let root = std::env::temp_dir().join(format!("atria-sched-claim-{}", std::process::id()));
        std::fs::create_dir_all(&root).unwrap();
        let now = chrono::DateTime::parse_from_rfc3339("2026-01-02T00:30:00Z").unwrap().timestamp();
        save_jobs(&root, &[
            job("once", "2026-01-01T00:00:00Z", 0),
            job("hourly", "2026-01-01T00:00:00Z", 60),
            job("later", "2026-01-03T00:00:00Z", 0),
        ])
        .unwrap();

        let due: Vec<String> = claim_due(&root, now).into_iter().map(|j| j.id).collect();
        assert_eq!(due, ["once", "hourly"]);
        assert!(claim_due(&root, now).is_empty(), "nothing fires twice");
        let left = load_jobs(&root);
        assert_eq!(left.len(), 2);
        assert_eq!(left.iter().find(|j| j.id == "hourly").unwrap().next_run, "2026-01-02T01:00:00Z");
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn a_result_that_arrives_later_is_never_marked_as_read() {
        let root = std::env::temp_dir().join(format!("atria-sched-ack-{}", std::process::id()));
        std::fs::create_dir_all(&root).unwrap();
        let result = |id: &str, ran_at: &str| ScheduleResult {
            job_id: id.into(),
            label: id.into(),
            ran_at: ran_at.into(),
            prompt: "p".into(),
            output: "o".into(),
            is_error: false,
            caught_up: false,
        };
        // The first line is from an older version, without milliseconds.
        append_log(&root, &result("old", "2026-01-01T00:00:05Z"));
        append_log(&root, &result("seen", "2026-01-01T00:00:05.120Z"));
        append_log(&root, &result("new", "2026-01-01T00:00:05.480Z"));
        assert_eq!(ack_log(&root, "nonsense"), 3);
        assert_eq!(ack_log(&root, "2026-01-01T00:00:05.120Z"), 1);
        assert_eq!(read_log(&root).iter().map(|r| r.job_id.as_str()).collect::<Vec<_>>(), ["new"]);
        let _ = std::fs::remove_dir_all(&root);
    }

    // Not on Windows: the credential store there is the developer's own, and
    // this id is the one the installed app uses.
    #[cfg(not(windows))]
    #[test]
    fn scheduler_key_never_stays_in_the_connection_file() {
        use super::*;

        let root = std::env::temp_dir().join(format!("atria-scheduler-test-{}", std::process::id()));
        std::fs::create_dir_all(&root).unwrap();
        // The format older versions wrote.
        std::fs::write(
            conn_path(&root),
            r#"{"api_key":"legacy-key","base_url":"https://example.test","model":"m","kind":"openai"}"#,
        )
        .unwrap();

        assert_eq!(load_conn(&root).unwrap().api_key, "legacy-key");
        assert!(!std::fs::read_to_string(conn_path(&root)).unwrap().contains("legacy-key"));
        assert_eq!(load_conn(&root).unwrap().api_key, "legacy-key");

        clear_conn(&root);
        assert!(load_conn(&root).is_none());
        assert_eq!(crate::secrets::get(&root, CONN_SECRET_ID).unwrap(), None);
        let _ = std::fs::remove_dir_all(&root);
    }
}
