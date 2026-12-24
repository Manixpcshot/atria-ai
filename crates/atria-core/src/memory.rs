//! Persistent note storage for the `remember` / `recall` agent tools.

use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use std::sync::{Mutex, MutexGuard};

/// Held from reading the file to writing it back, so two holders in this
/// program cannot drop each other's notes.
static FILE: Mutex<()> = Mutex::new(());

fn lock() -> MutexGuard<'static, ()> {
    FILE.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// A single saved note.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Note {
    pub title: String,
    pub content: String,
    pub ts: String,
}

#[derive(Debug, Default, Serialize, Deserialize)]
struct Store {
    notes: Vec<Note>,
}

/// JSON-file-backed note store.
#[derive(Debug)]
pub struct MemoryStore {
    path: Option<PathBuf>,
    notes: Vec<Note>,
}

impl MemoryStore {
    /// Open (or create) a store at `path`.
    pub fn open(path: impl Into<PathBuf>) -> Self {
        let path = path.into();
        let _guard = lock();
        let notes = read_notes(&path).unwrap_or_default();
        Self { path: Some(path), notes }
    }

    /// Take over what another holder of the same file wrote in the meantime.
    /// A running answer, the scheduler and the memory page can all have the
    /// store open; writing from an old copy would drop the others' notes.
    fn refresh(&mut self) {
        if let Some(notes) = self.path.as_deref().and_then(read_notes) {
            self.notes = notes;
        }
    }

    /// Store that lives only in RAM (used in tests).
    pub fn in_memory() -> Self {
        Self { path: None, notes: Vec::new() }
    }

    pub fn add(&mut self, title: String, content: String) -> Result<(), String> {
        let ts = chrono::Utc::now().format("%Y-%m-%d %H:%M UTC").to_string();
        let _guard = lock();
        self.refresh();
        self.notes.push(Note { title, content, ts });
        self.save()
    }

    /// Remove one note. Returns false when no such note exists (any more).
    pub fn remove(&mut self, title: &str, content: &str, ts: &str) -> Result<bool, String> {
        let _guard = lock();
        self.refresh();
        let Some(at) = self
            .notes
            .iter()
            .position(|n| n.title == title && n.content == content && n.ts == ts)
        else {
            return Ok(false);
        };
        self.notes.remove(at);
        self.save().map(|()| true)
    }

    pub fn clear(&mut self) -> Result<(), String> {
        let _guard = lock();
        self.notes.clear();
        self.save()
    }

    pub fn notes(&self) -> &[Note] {
        &self.notes
    }

    /// Case-insensitive search in title + content, newest first; notes with
    /// more of the words come before those with fewer. `None` lists everything.
    pub fn search(&self, q: Option<&str>) -> Vec<&Note> {
        // Persian text comes with Arabic letters from some keyboards.
        let plain = |s: &str| s.to_lowercase().replace('ي', "ی").replace('ك', "ک");
        let query = plain(q.unwrap_or("").trim());
        if query.is_empty() {
            return self.notes.iter().rev().collect();
        }
        let words: Vec<&str> = query.split_whitespace().collect();
        let mut found: Vec<(usize, &Note)> = self
            .notes
            .iter()
            .rev()
            .filter_map(|n| {
                let text = plain(&format!("{}\n{}", n.title, n.content));
                let hits = words.iter().filter(|w| text.contains(**w)).count() + usize::from(text.contains(&query));
                (hits > 0).then_some((hits, n))
            })
            .collect();
        found.sort_by_key(|(hits, _)| std::cmp::Reverse(*hits));
        found.into_iter().map(|(_, n)| n).collect()
    }

    fn save(&self) -> Result<(), String> {
        let Some(path) = &self.path else { return Ok(()) };
        let text = serde_json::to_string_pretty(&Store { notes: self.notes.clone() }).map_err(|e| e.to_string())?;
        crate::store::write_atomic(path, text.as_bytes())
    }
}

fn read_notes(path: &std::path::Path) -> Option<Vec<Note>> {
    crate::store::read_json::<Store>(path).map(|st| st.notes)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn add_search_roundtrip() {
        let dir = std::env::temp_dir().join(format!("atria-mem-test-{}", std::process::id()));
        let path = dir.join("memory.json");
        let _ = std::fs::remove_dir_all(&dir);

        let mut mem = MemoryStore::open(&path);
        mem.add("قهوه".into(), "قهوه با شیر بدون شکر".into()).unwrap();
        mem.add("project".into(), "Atria uses Rust".into()).unwrap();

        let mut mem2 = MemoryStore::open(&path);
        assert_eq!(mem2.notes().len(), 2, "store must persist to disk");
        assert_eq!(mem2.search(Some("rust")).len(), 1);
        assert_eq!(mem2.search(Some("قهوه")).len(), 1);
        assert_eq!(mem2.search(None)[0].title, "project", "newest first");
        assert_eq!(mem2.search(Some("which language does Atria use"))[0].title, "project");
        assert_eq!(mem2.search(Some("قهوه شكر")).len(), 1, "Arabic letters are the same word");
        assert!(mem2.search(Some("nothing")).is_empty());

        mem2.clear().unwrap();
        assert_eq!(MemoryStore::open(&path).notes().len(), 0);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn two_open_stores_keep_each_others_notes() {
        let dir = std::env::temp_dir().join(format!("atria-mem-shared-{}", std::process::id()));
        let path = dir.join("memory.json");
        let _ = std::fs::remove_dir_all(&dir);

        let mut chat = MemoryStore::open(&path);
        let mut page = MemoryStore::open(&path);
        page.add("from page".into(), "a".into()).unwrap();
        chat.add("from chat".into(), "b".into()).unwrap();
        let all = MemoryStore::open(&path);
        assert_eq!(all.notes().len(), 2);

        let first = all.notes()[0].clone();
        assert!(chat.remove(&first.title, &first.content, &first.ts).unwrap());
        assert!(!chat.remove(&first.title, &first.content, &first.ts).unwrap());
        let left = MemoryStore::open(&path);
        assert_eq!(left.notes().len(), 1);
        assert_eq!(left.notes()[0].title, "from chat");
        let _ = std::fs::remove_dir_all(&dir);
    }
}


/// Extract short, explicit user facts from a text block using the active
/// connection. Returns at most `max` (title, content) pairs. Powers the
/// explicit memory button (and the opt-in auto-memory).
pub async fn extract_memory_facts(
    cfg: &crate::client::ClientConfig,
    text: &str,
    max: usize,
) -> Result<Vec<(String, String)>, String> {
    use crate::types::{Block, Message, Role};
    let text = text.trim();
    if text.is_empty() {
        return Ok(Vec::new());
    }
    let prompt = format!(
        "You are the memory extractor inside the Atria desktop app. From the message below, extract at most {max} facts that the USER explicitly stated about themselves or their own setup (names, roles, projects, preferences, deadlines, technical choices). Ignore hypothetical, third-party, or general-knowledge statements. Respond with ONLY a JSON array of objects \"title\": short Persian title, \"content\": the fact — no prose, no markdown, no extra text. If nothing is worth remembering, respond with [].

---
{text}"
    );
    let messages = vec![Message {
        role: Role::User,
        content: vec![Block::Text { text: prompt }],
    }];
    let stop = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
    let turn = crate::client::send(cfg, &messages, &[], |_| {}, stop)
        .await
        .map_err(|e| format!("Memory extraction failed: {e}"))?;
    let raw = turn.message.plain_text();
    let Some(start) = raw.find('[') else {
        return Ok(Vec::new());
    };
    let Some(end) = raw.rfind(']') else {
        return Ok(Vec::new());
    };
    if end < start {
        return Ok(Vec::new());
    }
    let items: Vec<serde_json::Value> =
        serde_json::from_str(&raw[start..=end]).map_err(|e| format!("The model's answer was not valid JSON: {e}"))?;
    let mut out = Vec::new();
    for it in items.into_iter().take(max.max(1)) {
        let title = it.get("title").and_then(serde_json::Value::as_str).map(str::trim).unwrap_or("");
        let content = it.get("content").and_then(serde_json::Value::as_str).map(str::trim).unwrap_or("");
        if title.is_empty() || content.is_empty() {
            continue;
        }
        out.push((title.to_string(), content.to_string()));
    }
    Ok(out)
}
