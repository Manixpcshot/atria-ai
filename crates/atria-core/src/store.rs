//! Safe names and safe writes for the files under `~/.atria`.

use std::path::Path;

/// Replaces a file in one step: a crash or a full disk leaves the old content,
/// never half of the new one.
pub fn write_atomic(path: &Path, bytes: &[u8]) -> Result<(), String> {
    use std::io::Write as _;
    let fail = |e: std::io::Error| format!("{}: {e}", path.display());
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(fail)?;
    }
    let mut name = path.file_name().unwrap_or_default().to_os_string();
    name.push(".tmp");
    let tmp = path.with_file_name(name);
    let written = std::fs::File::create(&tmp).and_then(|mut file| {
        file.write_all(bytes)?;
        file.sync_all()
    });
    written.and_then(|()| std::fs::rename(&tmp, path)).map_err(|e| {
        let _ = std::fs::remove_file(&tmp);
        fail(e)
    })
}

/// Reads a JSON file. A damaged one is kept under another name, so the next
/// save does not destroy what could still be rescued from it.
pub fn read_json<T: serde::de::DeserializeOwned>(path: &Path) -> Option<T> {
    let raw = std::fs::read(path).ok()?;
    let text = std::str::from_utf8(&raw).ok().map(|t| t.trim_start_matches('\u{feff}'));
    if let Some(value) = text.and_then(|t| serde_json::from_str(t).ok()) {
        return Some(value);
    }
    if !raw.is_empty() {
        let stem = path.file_stem().unwrap_or_default().to_string_lossy();
        let _ = std::fs::rename(path, path.with_file_name(format!("{stem}.damaged.json")));
    }
    None
}

/// Sanitize a chat id into a safe file-stem: only ASCII letters, digits, `-`
/// and `_`; anything else collapses to `_`; capped at 64 chars; never empty.
pub fn sanitize_file_id(id: &str) -> String {
    let mut out = String::with_capacity(id.len().min(64));
    for c in id.chars() {
        if out.len() >= 64 {
            break;
        }
        if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
            out.push(c);
        } else {
            out.push('_');
        }
    }
    let trimmed = out.trim_matches(|c| c == '_' || c == '-').to_string();
    if trimmed.is_empty() {
        "chat".to_string()
    } else {
        trimmed
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_damaged_file_is_set_aside_and_writes_replace_whole_files() {
        let dir = std::env::temp_dir().join(format!("atria-store-{}", std::process::id()));
        let file = dir.join("list.json");
        write_atomic(&file, b"[1,2").unwrap();
        assert_eq!(read_json::<Vec<u8>>(&file), None);
        assert_eq!(std::fs::read(dir.join("list.damaged.json")).unwrap(), b"[1,2");
        write_atomic(&file, "\u{feff}[3]".as_bytes()).unwrap();
        assert_eq!(read_json::<Vec<u8>>(&file), Some(vec![3]));
        assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 2, "no temporary file is left");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn plain_id_unchanged() {
        assert_eq!(sanitize_file_id("c1758000000abcd"), "c1758000000abcd");
    }

    #[test]
    fn traversal_is_neutralized() {
        let s = sanitize_file_id("../../etc/passwd");
        assert!(!s.contains('/') && !s.contains('.') && !s.contains('\\'));
        assert!(s.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_'));
    }

    #[test]
    fn windows_separators_neutralized() {
        let s = sanitize_file_id("a\\b:c*d?e\"f<g>h|i");
        assert!(s.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_'));
    }

    #[test]
    fn empty_and_unicode_fall_back() {
        assert_eq!(sanitize_file_id(""), "chat");
        assert_eq!(sanitize_file_id("___"), "chat");
        assert_eq!(sanitize_file_id("chat id / 1"), "chat_id___1");
    }

    #[test]
    fn long_ids_are_capped() {
        let s = sanitize_file_id(&"x".repeat(500));
        assert!(s.len() <= 64);
    }
}
