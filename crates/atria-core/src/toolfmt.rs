//! Robust extraction of text-embedded tool calls.
//!
//! DeepSeek-family models (web + DSML harnesses) emit tool calls as *text*:
//! `<tool>{'name': ..., 'arguments': {...}, '_nonce': ...}</tool>` with Python
//! quoting, plus DSML markup families (`<｜DSML｜invoke name="...">`, the
//! double-pipe `<｜｜DSML｜｜ calls>` variant and the ASCII `| DSML | parameter |`
//! debris seen from gateways). All are normalized into `(clean_text, calls)`.

use crate::types::{Block, Message};
use regex::Regex;
use serde_json::{json, Value};
use std::sync::OnceLock;

/// Where a `<tool>` or `<tool_call>` tag starts. `<tooltip>` and a `<tool` at
/// the very end of the text are not such tags.
fn tool_tag(text: &str) -> Option<usize> {
    text.match_indices("<tool")
        .find(|(at, m)| text[at + m.len()..].starts_with(['>', '_', ' ', '\n', '\r', '\t']))
        .map(|(at, _)| at)
}

/// The first closing tag and its length. Hermes-style models (Qwen and others
/// on local servers) close with `</tool_call>`, DeepSeek with `</tool>`.
fn close_tag(text: &str) -> Option<(usize, usize)> {
    ["</tool>", "</tool_call>"].into_iter().filter_map(|tag| text.find(tag).map(|at| (at, tag.len()))).min()
}

/// Where the last tool tag starts, when that tag is not closed yet. The tag
/// itself may have arrived only in part (`<too`).
fn open_tail(text: &str) -> Option<usize> {
    let mut last = None;
    let mut from = 0;
    while let Some(at) = tool_tag(&text[from..]) {
        last = Some(from + at);
        from += at + "<tool".len();
    }
    last.filter(|at| close_tag(&text[*at..]).is_none())
        .or_else(|| (1..="<tool".len()).find(|n| text.ends_with(&"<tool"[..*n])).map(|n| text.len() - n))
}

/// Where DSML markup starts: the first `DSML` that has a pipe right before it,
/// counted from its `<` (or from its pipes when a gateway ate the `<`).
fn dsml_start(text: &str) -> Option<usize> {
    text.match_indices("DSML").find_map(|(at, _)| {
        let before = &text[..at];
        let lead = &before[before.trim_end_matches(['|', '｜', '/', '<', ' ', '\t']).len()..];
        if !lead.contains(['|', '｜']) {
            return None;
        }
        Some(at - lead.len() + lead.rfind('<').unwrap_or(0))
    })
}

/// Where a DSML parameter value ends.
fn value_end(text: &str) -> usize {
    let plain = ["</parameter>", "<parameter name=", "</invoke>", "<invoke name="].into_iter().filter_map(|tag| text.find(tag));
    plain.chain(dsml_start(text)).min().unwrap_or(text.len())
}

/// One wrapper tag of an invoke block, in any dialect.
fn wrapper_tag() -> &'static Regex {
    static TAG: OnceLock<Regex> = OnceLock::new();
    TAG.get_or_init(|| {
        Regex::new(r"<\s*/?\s*(?:[|｜][|｜\s]*DSML[|｜\s]*|\w+:)?\s*(?:parameter|invoke|calls|tool_calls|function_calls)\b[^<>\n]*>").expect("valid pattern")
    })
}

/// Full cleanup: strip every tool-markup family, return (clean, [(name, input)]).
pub fn parse_tool_markup(text: &str) -> (String, Vec<(String, Value)>) {
    let mut calls: Vec<(String, Value)> = Vec::new();

    // Family A: <tool>…</tool> (also <tool_call>) with lenient JSON bodies.
    let mut clean = String::new();
    let mut s = text;
    loop {
        let start = match tool_tag(s) {
            Some(p) => p,
            None => break,
        };
        clean.push_str(&s[..start]);
        let after = &s[start..];
        let open_end = match after.find('>') {
            Some(p) => p + 1,
            None => {
                s = after;
                break;
            }
        };
        let body_all = &after[open_end..];
        let (end, closer) = close_tag(body_all).unwrap_or((body_all.len(), 0));
        let body = &body_all[..end];
        let consumed = open_end + end + closer;
        match parse_tool_body(body) {
            Some(call) => {
                calls.push(call);
                let tail_all = &after[consumed.min(after.len())..];
                let noise_end = noise_len(tail_all);
                s = &tail_all[noise_end..];
            }
            None => {
                let keep_to = consumed.min(after.len());
                clean.push_str(&after[..keep_to]);
                s = &after[keep_to..];
            }
        }
    }
    clean.push_str(s);

    // Family B: DSML invoke grammar (single-, double- and ASCII-pipe dialects).
    let clean = extract_dsml(&clean, &mut calls);

    // Family C: leftover debris lines.
    let clean = strip_noise(&clean);
    // Text without markup stays exactly as it came. A reply that continues in a
    // second part would otherwise lose the space between two words.
    let clean = if calls.is_empty() && clean.trim() == text.trim() { text.to_string() } else { clean.trim().to_string() };

    // de-dupe identical (name,input) pairs produced by duplicated markers
    let mut uniq: Vec<(String, Value)> = Vec::new();
    for c in calls {
        if !uniq.iter().any(|u| u.0 == c.0 && u.1 == c.1) {
            uniq.push(c);
        }
    }
    (clean, uniq)
}

/// Length of trailing pipe-noise after a tool block
/// (e.g. ` | | | DSML | | | parameter | invoke | | | | | | | </tool>`).
fn noise_len(s: &str) -> usize {
    let t = s.trim_start();
    let lead = s.len() - t.len();
    let core = t.trim_start_matches(|c| c == '|' || c == '｜' || c == ' ' || c == '\t' || c == '\r');
    let looks_noise = core.starts_with("DSML")
        || core.starts_with("parameter")
        || core.starts_with("invoke")
        || core.starts_with("calls>")
        || core.starts_with("tool_calls");
    if looks_noise {
        let line_end = t.find('\n').map(|p| p + 1).unwrap_or(t.len());
        let mut n = lead + line_end;
        let after = &s[n..];
        let trimmed = after.trim_start();
        for closer in ["</tool>", "tool_call>"] {
            if trimmed.starts_with(closer) {
                n += after.len() - trimmed.len() + closer.len();
                break;
            }
        }
        return n;
    }
    if let Some((0, len)) = close_tag(t) {
        return lead + len;
    }
    0
}

/// Drop standalone DSML/pipe debris lines (Family C).
fn strip_noise(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for line in s.split_inclusive('\n') {
        let pipes = line.matches('|').count() + line.matches("｜").count();
        let core = line.trim().trim_matches(|c| c == '|' || c == '｜').trim();
        // Table rows have pipes too, so plain words are not enough.
        let is_debris = (pipes >= 2
            && (core.contains("DSML")
                || core.contains("parameter name=")
                || core.contains("invoke name=")
                || core.contains("calls>")))
            || core == "</tool>"
            || core == "</tool_call>"
            || core == "tool_call>";
        if is_debris {
            continue;
        }
        out.push_str(line);
    }
    out
}

/// Extract DSML `invoke name="x"` + `parameter name="p" string="b">value` blocks.
fn extract_dsml(s: &str, calls: &mut Vec<(String, Value)>) -> String {
    let mut clean = String::new();
    let mut rest = s;
    loop {
        let mp = match rest.find("invoke name=\"") {
            Some(p) => p,
            None => break,
        };
        // prose before the markup wrapper is kept; wrapper junk is dropped
        let before = &rest[..mp];
        let mut cut = mp;
        for (i, _) in before.match_indices('<') {
            let tail = &before[i..];
            if tail.contains("DSML") || tail.contains("calls") || tail.contains("invoke") {
                cut = i;
            }
        }
        let keep = strip_noise(&before[..cut]);
        let keep = keep.trim();
        if !keep.is_empty() {
            if !clean.is_empty() {
                clean.push('\n');
            }
            clean.push_str(keep);
        }
        let after = &rest[mp + "invoke name=\"".len()..];
        let name: String = after.split('"').next().unwrap_or("").to_string();
        let mut region = after.get(name.len() + 1..).unwrap_or("");
        region = match region.find('>') {
            Some(p) => &region[p + 1..],
            None => region,
        };
        let mut params: Vec<(String, String, bool)> = Vec::new();
        loop {
            // parameters may be prefixed by a DSML wrapper token
            let pp = match region.find("parameter name=\"") {
                Some(p) => p,
                None => break,
            };
            if region[..pp].contains("invoke") {
                break;
            }
            region = &region[pp..];
            let pa = &region["parameter name=\"".len()..];
            let pname: String = pa.split('"').next().unwrap_or("").to_string();
            let r2 = pa.get(pname.len() + 1..).unwrap_or("");
            let Some(tag_end) = r2.find('>') else { break };
            let is_string = r2[..tag_end].contains("string=\"true\"");
            let body = &r2[tag_end + 1..];
            // The value may be a whole file, so it ends at the next tag, not at the line.
            let end = value_end(body);
            let closed = body[end..].starts_with("</");
            let value = if closed { &body[..end] } else { body[..end].trim_end() };
            params.push((pname, value.to_string(), is_string));
            region = &body[end..];
        }
        if !name.is_empty() {
            calls.push((name, params_to_input(&params)));
        }
        rest = region;
    }
    if rest.len() < s.len() {
        let rest = wrapper_tag().replace_all(rest, "");
        if !clean.is_empty() && !rest.trim().is_empty() {
            clean.push('\n');
        }
        clean.push_str(rest.trim_start());
    } else {
        clean.push_str(rest);
    }
    strip_noise(&clean)
}

/// Merge DSML parameters into one input object (envelopes unwrapped).
fn params_to_input(params: &[(String, String, bool)]) -> Value {
    let mut obj = serde_json::Map::new();
    for (k, v, is_string) in params {
        if matches!(k.as_str(), "arguments" | "input" | "parameters" | "args") {
            if let Some(val) = lenient_json(v) {
                if let Some(o) = val.as_object() {
                    for (ik, iv) in o {
                        obj.insert(ik.clone(), iv.clone());
                    }
                    continue;
                }
            }
        }
        let val = if *is_string {
            Value::String(v.clone())
        } else {
            lenient_json(v).unwrap_or_else(|| Value::String(v.clone()))
        };
        obj.insert(k.clone(), val);
    }
    Value::Object(obj)
}

/// Lenient body parser for `<tool>…</tool>` payloads.
fn parse_tool_body(body: &str) -> Option<(String, Value)> {
    let b = body.trim();
    if b.is_empty() {
        return None;
    }
    if let Some(v) = lenient_json(b) {
        return from_envelope(&v);
    }
    let name = find_str_field(b, "name")?;
    if !name
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-' || c == '.' || c == '/')
    {
        return None;
    }
    let mut input = Value::Object(serde_json::Map::new());
    for key in ["input", "arguments", "parameters", "args"] {
        if let Some(obj) = find_obj_field(b, key) {
            input = obj;
            break;
        }
    }
    Some((name, input))
}

fn from_envelope(v: &Value) -> Option<(String, Value)> {
    let name = v.get("name").and_then(Value::as_str)?.to_string();
    if name.is_empty() {
        return None;
    }
    let mut input = v
        .get("input")
        .or_else(|| v.get("arguments"))
        .or_else(|| v.get("parameters"))
        .or_else(|| v.get("args"))
        .cloned()
        .unwrap_or_else(|| json!({}));
    if let Some(o) = input.as_object_mut() {
        o.remove("_nonce");
        o.remove("nonce");
    }
    Some((name, input))
}

/// JSON parse with repairs: Python quotes and constants, raw control
/// characters, Windows paths with single backslashes, a comma before a bracket.
fn lenient_json(s: &str) -> Option<Value> {
    let t = s.trim();
    if let Ok(v) = serde_json::from_str::<Value>(t) {
        return Some(v);
    }
    let mut repaired = String::with_capacity(t.len() + 16);
    let mut quote: Option<char> = None;
    let chars: Vec<char> = t.chars().collect();
    let mut i = 0usize;
    while i < chars.len() {
        let c = chars[i];
        i += 1;
        let Some(q) = quote else {
            match c {
                '\'' | '"' => {
                    quote = Some(c);
                    repaired.push('"');
                }
                '}' | ']' => {
                    let kept = repaired.trim_end();
                    if let Some(kept) = kept.strip_suffix(',') {
                        repaired.truncate(kept.len());
                    }
                    repaired.push(c);
                }
                'T' | 'F' | 'N' => {
                    let word: String = chars[i - 1..].iter().take_while(|c| c.is_ascii_alphabetic()).collect();
                    match word.as_str() {
                        "True" => repaired.push_str("true"),
                        "False" => repaired.push_str("false"),
                        "None" => repaired.push_str("null"),
                        other => repaired.push_str(other),
                    }
                    i += word.len() - 1;
                }
                _ => repaired.push(c),
            }
            continue;
        };
        match c {
            _ if c == q => {
                quote = None;
                repaired.push('"');
            }
            '"' => repaired.push_str("\\\""),
            '\n' => repaired.push_str("\\n"),
            '\r' => repaired.push_str("\\r"),
            '\t' => repaired.push_str("\\t"),
            '\\' => {
                let next = chars.get(i).copied().unwrap_or(' ');
                let is_unicode = next == 'u' && chars.len() >= i + 5 && chars[i + 1..i + 5].iter().all(char::is_ascii_hexdigit);
                match next {
                    '\'' => {
                        repaired.push('\'');
                        i += 1;
                    }
                    '"' | '\\' | '/' | 'b' | 'f' | 'n' | 'r' | 't' => {
                        repaired.push('\\');
                        repaired.push(next);
                        i += 1;
                    }
                    _ if is_unicode => repaired.push('\\'),
                    _ => repaired.push_str("\\\\"),
                }
            }
            _ => repaired.push(c),
        }
    }
    serde_json::from_str::<Value>(&repaired).ok()
}

fn find_str_field(s: &str, key: &str) -> Option<String> {
    for pat in [format!("\"{key}\""), format!("'{key}'")] {
        if let Some(p) = s.find(&pat) {
            let after = &s[p + pat.len()..];
            let after = after.trim_start();
            let after = after.strip_prefix(':')?.trim_start();
            let q = after.chars().next()?;
            if q == '"' || q == '\'' {
                let inner = &after[1..];
                let end = inner.find(q)?;
                return Some(inner[..end].to_string());
            }
        }
    }
    None
}

fn find_obj_field(s: &str, key: &str) -> Option<Value> {
    for pat in [format!("\"{key}\""), format!("'{key}'")] {
        if let Some(p) = s.find(&pat) {
            let after = &s[p + pat.len()..].trim_start().strip_prefix(':')?.trim_start();
            if !after.starts_with('{') {
                continue;
            }
            let mut depth = 0usize;
            let mut in_str = false;
            let mut quote = '"';
            let mut escaped = false;
            for (i, c) in after.char_indices() {
                if in_str {
                    if escaped {
                        escaped = false;
                    } else if c == '\\' {
                        escaped = true;
                    } else if c == quote {
                        in_str = false;
                    }
                } else if c == '"' || c == '\'' {
                    in_str = true;
                    quote = c;
                } else if c == '{' {
                    depth += 1;
                } else if c == '}' {
                    depth -= 1;
                    if depth == 0 {
                        if let Some(v) = lenient_json(&after[..=i]) {
                            return Some(v);
                        }
                        break;
                    }
                }
            }
        }
    }
    None
}

/// Rewrite a message: pull text-embedded tool calls into real ToolUse blocks.
pub fn extract_tool_calls(msg: &mut Message) {
    let mut collected: Vec<(String, Value)> = Vec::new();
    let mut new_blocks: Vec<Block> = Vec::new();
    for b in msg.content.drain(..) {
        match b {
            Block::Text { text } => {
                let (clean, calls) = parse_tool_markup(&text);
                collected.extend(calls);
                if !clean.trim().is_empty() {
                    new_blocks.push(Block::Text { text: clean });
                }
            }
            other => new_blocks.push(other),
        }
    }
    for (name, input) in collected {
        new_blocks.push(Block::ToolUse { id: crate::client::new_call_id(), name, input });
    }
    msg.content = new_blocks;
}

/// Live stream filter: hides tool markup from the visible text as it streams.
#[derive(Default)]
pub struct LiveFilter {
    holding: bool,
    buf: String,
}

/// The part of a held text that the user may see.
fn visible(held: &str) -> Option<String> {
    let (clean, calls) = parse_tool_markup(held);
    if clean.trim().is_empty() {
        return None;
    }
    // A cut inside a sentence keeps the space before the next word.
    let tail = if calls.is_empty() { "" } else { &held[held.trim_end().len()..] };
    Some(clean + tail)
}

/// Whether the held text is a finished piece of markup.
fn held_is_complete(held: &str) -> bool {
    if held.contains("end▁of") {
        return true;
    }
    if held.contains("invoke name=") {
        // A parameter may be a file of many lines: only the closing wrapper is an end.
        static END: OnceLock<Regex> = OnceLock::new();
        let end = END.get_or_init(|| Regex::new(r"</[^<>\n]*calls\s*>").expect("valid pattern"));
        return end.is_match(held);
    }
    // The opening `<tool_call>` is not an end.
    if held.contains("</tool>") || held.replace("<tool_call>", "").contains("tool_call>") {
        return true;
    }
    // Pipes and `DSML` with no call after them for two lines: ordinary text.
    tool_tag(held).is_none() && held.trim_start().matches('\n').count() >= 2
}

impl LiveFilter {
    pub fn feed(&mut self, delta: &str) -> Vec<String> {
        self.buf.push_str(delta);
        let mut out = Vec::new();
        loop {
            if !self.holding {
                // «DSML» فقط وقتی نشانه است که پشتش لوله باشد — نه در متن عادی
                let at = [tool_tag(&self.buf), self.buf.find("<｜"), dsml_start(&self.buf)].into_iter().flatten().min();
                match at {
                    Some(0) => {
                        self.holding = true;
                    }
                    Some(p) => {
                        out.push(self.buf[..p].to_string());
                        self.buf = self.buf[p..].to_string();
                        self.holding = true;
                    }
                    None => {
                        let keep = 8.min(self.buf.len());
                        let mut release = self.buf.len() - keep;
                        // never split a multibyte char (Persian text!)
                        while release > 0 && !self.buf.is_char_boundary(release) {
                            release -= 1;
                        }
                        if release > 0 {
                            out.push(self.buf[..release].to_string());
                            self.buf = self.buf[release..].to_string();
                        }
                        break;
                    }
                }
            } else {
                let done = held_is_complete(&self.buf);
                if done {
                    // The next call may have begun in the same piece; keep holding it.
                    let next = open_tail(&self.buf).filter(|at| *at > 0);
                    let rest = self.buf.split_off(next.unwrap_or(self.buf.len()));
                    out.extend(visible(&self.buf));
                    self.buf = rest;
                    self.holding = false; // the next round looks at the rest
                } else {
                    break;
                }
            }
        }
        out
    }
    /// پایان جریان: باقی‌ماندهٔ بافر را آزاد کن — وگرنه دم متن می‌پرد.
    pub fn finish(&mut self) -> Vec<String> {
        let mut out = Vec::new();
        if self.buf.is_empty() {
            return out;
        }
        if self.holding {
            out.extend(visible(&self.buf));
        } else {
            out.push(self.buf.clone());
        }
        self.buf.clear();
        self.holding = false;
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finish_flushes_tail() {
        let mut f = LiveFilter::default();
        let mid: String = f.feed("متن عادی تا انتها").into_iter().collect();
        let rest: String = f.finish().into_iter().collect();
        assert_eq!(mid + &rest, "متن عادی تا انتها");
    }

    #[test]
    fn prose_with_dsml_word_not_held() {
        let mut f = LiveFilter::default();
        let mid: String = f.feed("DSML چیست؟ توضیح بده").into_iter().collect();
        let rest: String = f.finish().into_iter().collect();
        assert_eq!(mid + &rest, "DSML چیست؟ توضیح بده");
    }

    const TWO_CALLS: &str = "می‌خوانم.\n<tool_call>\n{\"name\": \"read_file\", \"arguments\": {\"path\": \"a.js\"}}\n</tool_call>\n<tool_call>\n{\"name\": \"read_file\", \"arguments\": {\"path\": \"b.js\"}}\n</tool_call>\nتمام.";

    #[test]
    fn every_tool_call_tag_is_one_call() {
        let (clean, calls) = parse_tool_markup(TWO_CALLS);
        let paths: Vec<_> = calls.iter().map(|(name, input)| (name.as_str(), input["path"].as_str().unwrap_or(""))).collect();
        assert_eq!(paths, [("read_file", "a.js"), ("read_file", "b.js")]);
        assert!(clean.starts_with("می‌خوانم.") && clean.ends_with("تمام."), "clean was: {clean:?}");
        assert!(!clean.contains("tool_call"), "clean was: {clean:?}");
    }

    #[test]
    fn tool_call_tags_never_show_while_streaming() {
        // Any piece size, because providers cut the text anywhere.
        let letters: Vec<char> = TWO_CALLS.chars().collect();
        for size in 1..=letters.len() {
            let mut filter = LiveFilter::default();
            let mut shown = String::new();
            for piece in letters.chunks(size) {
                shown.extend(filter.feed(&piece.iter().collect::<String>()));
            }
            shown.extend(filter.finish());
            assert!(!shown.contains("tool_call") && !shown.contains("read_file"), "size {size}: {shown:?}");
            assert!(shown.contains("می‌خوانم.") && shown.contains("تمام."), "size {size}: {shown:?}");
        }
    }

    #[test]
    fn screenshot_tool_with_quoted_json_and_dsml_debris() {
        let t = "<tool>{'name': 'list_files', 'arguments': {'path': 'NewFolder'}, '_nonce': 'u1w0kedo'}</tool> | | | DSML | | | parameter | invoke | | | | | | | </tool>";
        let (clean, calls) = parse_tool_markup(t);
        assert!(clean.trim().is_empty(), "clean was: {clean:?}");
        assert_eq!(calls.len(), 1, "calls: {calls:?}");
        assert_eq!(calls[0].0, "list_files");
        assert_eq!(calls[0].1["path"], "NewFolder");
        assert!(calls[0].1.get("_nonce").is_none());
    }

    #[test]
    fn dsml_single_pipe_unicode() {
        let t = "قبل\n<｜DSML｜tool_calls>\n<｜DSML｜invoke name=\"write\">\n<｜DSML｜parameter name=\"file_path\" string=\"true\">C:\\a\\b.txt\n<｜DSML｜parameter name=\"content\" string=\"true\">سلام دنیا\n\n";
        let (clean, calls) = parse_tool_markup(t);
        assert!(clean.contains("قبل"));
        assert!(!clean.contains("DSML"), "clean: {clean:?}");
        assert_eq!(calls.len(), 1, "calls: {calls:?}");
        assert_eq!(calls[0].0, "write");
        assert_eq!(calls[0].1["file_path"], "C:\\a\\b.txt");
        assert_eq!(calls[0].1["content"], "سلام دنیا");
    }

    #[test]
    fn dsml_double_pipe_with_json_param() {
        let t = "<｜｜DSML｜｜ calls>\n<｜｜DSML｜｜ invoke name=\"calc\">\n<｜｜DSML｜｜ parameter name=\"expression\" string=\"true\">2+2\n<｜｜DSML｜｜ parameter name=\"count\" string=\"false\">5";
        let (_clean, calls) = parse_tool_markup(t);
        assert_eq!(calls.len(), 1, "calls: {calls:?}");
        assert_eq!(calls[0].0, "calc");
        assert_eq!(calls[0].1["expression"], "2+2");
        assert_eq!(calls[0].1["count"], 5);
    }

    const FILE_CALL: &str = "می‌نویسم.\n<｜DSML｜tool_calls>\n<｜DSML｜invoke name=\"write_file\">\n<｜DSML｜parameter name=\"mode\" string=\"false\">7</｜DSML｜parameter>\n<｜DSML｜parameter name=\"content\" string=\"true\">line one\n\n  line | three\n</｜DSML｜parameter>\n<｜DSML｜parameter name=\"path\" string=\"true\">a.txt</｜DSML｜parameter>\n</｜DSML｜invoke>\n</｜DSML｜tool_calls>\nنوشته شد.";

    #[test]
    fn dsml_value_keeps_every_line() {
        let (clean, calls) = parse_tool_markup(FILE_CALL);
        assert_eq!(calls.len(), 1, "calls: {calls:?}");
        assert_eq!(calls[0].1, json!({"mode": 7, "content": "line one\n\n  line | three\n", "path": "a.txt"}));
        assert_eq!(clean, "می‌نویسم.\nنوشته شد.");
    }

    #[test]
    fn dsml_file_content_never_shows_while_streaming() {
        let letters: Vec<char> = FILE_CALL.chars().collect();
        for size in 1..=letters.len() {
            let mut filter = LiveFilter::default();
            let mut shown = String::new();
            for piece in letters.chunks(size) {
                shown.extend(filter.feed(&piece.iter().collect::<String>()));
            }
            shown.extend(filter.finish());
            for hidden in ["DSML", "line", "a.txt", "invoke"] {
                assert!(!shown.contains(hidden), "size {size}: {shown:?}");
            }
            assert!(shown.contains("می‌نویسم.") && shown.contains("نوشته شد."), "size {size}: {shown:?}");
        }
    }

    #[test]
    fn xml_invoke_without_pipes_leaves_no_debris() {
        let t = "باشد.\n<function_calls>\n<invoke name=\"bash\">\n<parameter name=\"command\">ls -la\npwd</parameter>\n</invoke>\n</function_calls>";
        let (clean, calls) = parse_tool_markup(t);
        assert_eq!(calls, vec![("bash".to_string(), json!({"command": "ls -la\npwd"}))]);
        assert_eq!(clean, "باشد.");
    }

    #[test]
    fn text_without_markup_keeps_its_spaces() {
        let (clean, _) = parse_tool_markup("ادامهٔ جمله ");
        assert_eq!(clean, "ادامهٔ جمله ");
    }

    #[test]
    fn python_style_bodies_are_repaired() {
        let cases = [
            (r"{'path': 'C:\\', 'all': True, 'x': None,}", json!({"path": "C:\\", "all": true, "x": null})),
            (r"{'text': 'it\'s'}", json!({"text": "it's"})),
            (r"{'path': 'C:\users\Ali'}", json!({"path": "C:\\users\\Ali"})),
            (r#"{'text': 'say "hi"', 'n': [1, 2,]}"#, json!({"text": "say \"hi\"", "n": [1, 2]})),
        ];
        for (body, want) in cases {
            assert_eq!(lenient_json(body), Some(want), "{body}");
        }
    }

    #[test]
    fn strict_json_tool_still_works() {
        let t = "خب:\n<tool>{\"name\":\"bash\",\"input\":{\"command\":\"ls\"}}</tool>";
        let (clean, calls) = parse_tool_markup(t);
        assert_eq!(clean, "خب:");
        assert_eq!(calls.len(), 1);
        assert_eq!(calls[0].1["command"], "ls");
    }

    #[test]
    fn long_code_payload_survives() {
        let code = "x = 1\n".repeat(1600);
        let t = format!(
            "<tool>{{'name': 'write_file', 'arguments': {{'path': 'a.py', 'content': '{code}'}}}}</tool>"
        );
        let (_clean, calls) = parse_tool_markup(&t);
        assert_eq!(calls.len(), 1, "calls len");
        assert_eq!(calls[0].0, "write_file");
        let c = calls[0].1["content"].as_str().unwrap_or("");
        assert_eq!(c.matches("x = 1").count(), 1600);
    }

    #[test]
    fn prose_without_tools_untouched() {
        let (clean, calls) = parse_tool_markup("سلام! حالت چطوره؟ <toolx> این برچسب نیست.");
        assert!(calls.is_empty());
        assert!(clean.contains("سلام"));
    }

    #[test]
    fn ordinary_text_is_never_changed() {
        for text in [
            "تگ <tooltip>راهنما</tooltip> و بعد متن",
            "از <tool استفاده نکن",
            "نوشتهٔ ناتمام <tool",
            "| parameter name | type |\n|---|---|\n| path | string |",
            "| tool_calls | list |\n| x | y |",
        ] {
            let (clean, calls) = parse_tool_markup(text);
            assert_eq!(clean, text);
            assert!(calls.is_empty());
            let mut f = LiveFilter::default();
            let mut shown = String::new();
            for ch in text.chars() {
                shown.extend(f.feed(&ch.to_string()));
            }
            shown.extend(f.finish());
            assert_eq!(shown, text);
        }
    }

    #[test]
    fn cut_off_markup_does_not_panic() {
        for text in ["invoke name=\"", "invoke name=\"x", "<｜DSML｜invoke name=\"a\"><｜DSML｜parameter name=\"p"] {
            let _ = parse_tool_markup(text);
        }
    }

    #[test]
    fn calls_found_in_text_get_different_ids() {
        let ids: Vec<String> = (0..2)
            .map(|_| {
                let mut m = Message {
                    role: crate::types::Role::Assistant,
                    content: vec![Block::Text { text: "<tool>{\"name\":\"calculator\",\"input\":{}}</tool>".into() }],
                };
                extract_tool_calls(&mut m);
                match &m.content[0] {
                    Block::ToolUse { id, .. } => id.clone(),
                    other => panic!("expected a tool call, got {other:?}"),
                }
            })
            .collect();
        assert_ne!(ids[0], ids[1]);
    }

    #[test]
    fn live_filter_hides_markup_char_by_char() {
        let t = "خب بریم <tool>{'name': 'list_files', 'arguments': {'path': '.'}}</tool> تمام";
        let mut f = LiveFilter::default();
        let mut shown = String::new();
        for ch in t.chars() {
            for p in f.feed(&ch.to_string()) {
                shown.push_str(&p);
            }
        }
        assert!(!shown.contains("<tool"), "leaked: {shown:?}");
        assert!(shown.contains("خب بریم"), "shown: {shown:?}");
    }
}
