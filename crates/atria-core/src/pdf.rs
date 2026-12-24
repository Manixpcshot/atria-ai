//! Text of a PDF: pages in order, compressed streams, object streams and the
//! `ToUnicode` tables of embedded fonts (without them Persian text is only
//! glyph numbers). Scans have no text; encrypted files are refused.

use flate2::read::ZlibDecoder;
use std::collections::{HashMap, HashSet};
use std::io::Read as _;

const MAX_TEXT: usize = 400_000;
const MAX_STREAM: u64 = 32 * 1024 * 1024;

#[derive(Debug, Clone, PartialEq)]
enum Val {
    Null,
    Num(f64),
    Name(String),
    Str(Vec<u8>),
    Arr(Vec<Val>),
    Dict(HashMap<String, Val>),
    Ref(u32),
    /// A bare word: `BT`, `Tj`, `obj`, `true`…
    Op(String),
}

impl Val {
    fn num(&self) -> Option<f64> {
        if let Val::Num(n) = self { Some(*n) } else { None }
    }
    fn is_name(&self, name: &str) -> bool {
        matches!(self, Val::Name(n) if n == name)
    }
}

type Dict = HashMap<String, Val>;

/// Reads PDF syntax. The same rules hold for files, page contents and CMaps.
struct Lexer<'a> {
    b: &'a [u8],
    i: usize,
}

fn is_delimiter(c: u8) -> bool {
    matches!(c, b'(' | b')' | b'<' | b'>' | b'[' | b']' | b'{' | b'}' | b'/' | b'%')
}

fn is_space(c: u8) -> bool {
    c.is_ascii_whitespace() || c == 0
}

fn find(b: &[u8], from: usize, needle: &[u8]) -> Option<usize> {
    b.get(from..)?.windows(needle.len()).position(|w| w == needle).map(|p| from + p)
}

impl<'a> Lexer<'a> {
    fn new(b: &'a [u8], i: usize) -> Self {
        Lexer { b, i }
    }

    fn skip_space(&mut self) {
        while let Some(&c) = self.b.get(self.i) {
            if c == b'%' {
                while self.b.get(self.i).is_some_and(|c| *c != b'\n' && *c != b'\r') {
                    self.i += 1;
                }
            } else if is_space(c) {
                self.i += 1;
            } else {
                return;
            }
        }
    }

    fn word(&mut self) -> &'a [u8] {
        let start = self.i;
        while self.b.get(self.i).is_some_and(|c| !is_space(*c) && !is_delimiter(*c)) {
            self.i += 1;
        }
        &self.b[start..self.i]
    }

    /// The next value, or `None` at the end. `depth` stops hostile nesting.
    fn next(&mut self, depth: usize) -> Option<Val> {
        self.skip_space();
        let c = *self.b.get(self.i)?;
        if depth > 40 {
            return None;
        }
        match c {
            b'/' => {
                self.i += 1;
                let raw = self.word();
                let mut name = Vec::with_capacity(raw.len());
                let mut k = 0;
                while k < raw.len() {
                    let hex = (raw[k] == b'#').then(|| raw.get(k + 1..k + 3)).flatten();
                    match hex.and_then(|h| std::str::from_utf8(h).ok()).and_then(|h| u8::from_str_radix(h, 16).ok()) {
                        Some(byte) => {
                            name.push(byte);
                            k += 3;
                        }
                        None => {
                            name.push(raw[k]);
                            k += 1;
                        }
                    }
                }
                Some(Val::Name(String::from_utf8_lossy(&name).into_owned()))
            }
            b'(' => Some(Val::Str(self.literal())),
            b'<' if self.b.get(self.i + 1) == Some(&b'<') => {
                self.i += 2;
                let mut dict = Dict::new();
                loop {
                    self.skip_space();
                    if self.b.get(self.i) == Some(&b'>') {
                        self.i = (self.i + 2).min(self.b.len());
                        return Some(Val::Dict(dict));
                    }
                    match self.next(depth + 1)? {
                        Val::Name(key) => {
                            self.skip_space();
                            if self.b.get(self.i) == Some(&b'>') {
                                continue; // a key without a value
                            }
                            let value = self.next(depth + 1)?;
                            dict.insert(key, value);
                        }
                        _ => continue, // damaged entry
                    }
                }
            }
            b'<' => {
                let end = find(self.b, self.i, b">").unwrap_or(self.b.len());
                let mut digits: Vec<u8> =
                    self.b[self.i + 1..end].iter().filter_map(|c| (*c as char).to_digit(16)).map(|d| d as u8).collect();
                if digits.len() % 2 == 1 {
                    digits.push(0);
                }
                self.i = (end + 1).min(self.b.len());
                Some(Val::Str(digits.chunks(2).map(|d| d[0] << 4 | d[1]).collect()))
            }
            b'[' => {
                self.i += 1;
                let mut items = Vec::new();
                loop {
                    self.skip_space();
                    match self.b.get(self.i) {
                        None => return Some(Val::Arr(items)),
                        Some(b']') => {
                            self.i += 1;
                            return Some(Val::Arr(items));
                        }
                        Some(_) => items.push(self.next(depth + 1)?),
                    }
                }
            }
            b')' | b'>' | b']' | b'{' | b'}' => {
                self.i += 1;
                Some(Val::Null)
            }
            _ => {
                let word = String::from_utf8_lossy(self.word()).into_owned();
                let Ok(number) = word.parse::<f64>() else {
                    return Some(if word == "null" { Val::Null } else { Val::Op(word) });
                };
                // `12 0 R` is a reference.
                if number >= 0.0 && word.bytes().all(|c| c.is_ascii_digit()) {
                    let back = self.i;
                    self.skip_space();
                    let generation = self.word();
                    if !generation.is_empty() && generation.iter().all(u8::is_ascii_digit) {
                        self.skip_space();
                        if self.word() == b"R" {
                            return Some(Val::Ref(number as u32));
                        }
                    }
                    self.i = back;
                }
                Some(Val::Num(number))
            }
        }
    }

    fn literal(&mut self) -> Vec<u8> {
        self.i += 1;
        let mut out = Vec::new();
        let mut open = 1;
        while let Some(&c) = self.b.get(self.i) {
            self.i += 1;
            match c {
                b'(' => {
                    open += 1;
                    out.push(c);
                }
                b')' => {
                    open -= 1;
                    if open == 0 {
                        break;
                    }
                    out.push(c);
                }
                b'\\' => {
                    let Some(&n) = self.b.get(self.i) else { break };
                    self.i += 1;
                    match n {
                        b'n' => out.push(b'\n'),
                        b'r' => out.push(b'\r'),
                        b't' => out.push(b'\t'),
                        b'b' | b'f' => out.push(b' '),
                        b'0'..=b'7' => {
                            let mut value = u32::from(n - b'0');
                            for _ in 0..2 {
                                let Some(d @ b'0'..=b'7') = self.b.get(self.i) else { break };
                                value = value * 8 + u32::from(d - b'0');
                                self.i += 1;
                            }
                            out.push(value as u8);
                        }
                        b'\r' => {
                            if self.b.get(self.i) == Some(&b'\n') {
                                self.i += 1;
                            }
                        }
                        b'\n' => {}
                        other => out.push(other),
                    }
                }
                _ => out.push(c),
            }
        }
        out
    }
}

struct Object {
    value: Val,
    /// Where the raw stream data is, when the object has a stream.
    stream: Option<(usize, usize)>,
}

struct Font {
    /// Character code -> text; `None` when the font has no usable table.
    map: Option<HashMap<u32, String>>,
    wide: bool,
    /// Glyph widths in thousandths of the font size.
    widths: HashMap<u32, f64>,
    default_width: f64,
}

struct Doc<'a> {
    b: &'a [u8],
    objects: HashMap<u32, Object>,
}

fn inflate(raw: &[u8]) -> Vec<u8> {
    let mut out = Vec::new();
    // A damaged tail still leaves the text before it.
    let _ = ZlibDecoder::new(raw).take(MAX_STREAM).read_to_end(&mut out);
    out
}

impl<'a> Doc<'a> {
    fn load(b: &'a [u8]) -> Self {
        let mut doc = Doc { b, objects: HashMap::new() };
        let mut i = 0;
        // Reading every object by its marker also works for damaged tables.
        while let Some(at) = find(b, i, b"obj") {
            i = at + 3;
            let Some(number) = object_number(b, at) else { continue };
            let mut lexer = Lexer::new(b, i);
            let Some(value) = lexer.next(0) else { continue };
            lexer.skip_space();
            let mut stream = None;
            if b.get(lexer.i..).is_some_and(|rest| rest.starts_with(b"stream")) {
                let mut start = lexer.i + 6;
                if b.get(start) == Some(&b'\r') {
                    start += 1;
                }
                if b.get(start) == Some(&b'\n') {
                    start += 1;
                }
                let start = start.min(b.len());
                let end = find(b, start, b"endstream").unwrap_or(b.len());
                stream = Some((start, end));
                i = end;
            } else {
                i = i.max(lexer.i);
            }
            doc.objects.insert(number, Object { value, stream });
        }
        doc.unpack_object_streams();
        doc
    }

    fn unpack_object_streams(&mut self) {
        let mut packs: Vec<u32> = self.objects.iter().filter(|(_, o)| matches!(&o.value, Val::Dict(d) if d.get("Type").is_some_and(|t| t.is_name("ObjStm")))).map(|(n, _)| *n).collect();
        packs.sort_unstable();
        for pack in packs {
            let Some(data) = self.stream(pack) else { continue };
            let Some(Val::Dict(dict)) = self.objects.get(&pack).map(|o| &o.value) else { continue };
            let count = self.number(dict.get("N")).unwrap_or(0.0) as usize;
            let first = self.number(dict.get("First")).unwrap_or(0.0) as usize;
            let mut head = Lexer::new(&data, 0);
            for _ in 0..count.min(20_000) {
                let (Some(Val::Num(number)), Some(Val::Num(offset))) = (head.next(0), head.next(0)) else { break };
                if let Some(value) = Lexer::new(&data, first.saturating_add(offset as usize)).next(0) {
                    self.objects.entry(number as u32).or_insert(Object { value, stream: None });
                }
            }
        }
    }

    /// Follow references to the value itself.
    fn get<'v>(&'v self, mut value: Option<&'v Val>) -> Option<&'v Val> {
        for _ in 0..16 {
            match value {
                Some(Val::Ref(n)) => value = self.objects.get(n).map(|o| &o.value),
                other => return other,
            }
        }
        None
    }

    fn dict<'v>(&'v self, value: Option<&'v Val>) -> Option<&'v Dict> {
        if let Some(Val::Dict(d)) = self.get(value) { Some(d) } else { None }
    }

    fn number(&self, value: Option<&Val>) -> Option<f64> {
        self.get(value).and_then(Val::num)
    }

    /// Decoded data of a stream; `None` for filters that hold no text (images).
    fn stream(&self, number: u32) -> Option<Vec<u8>> {
        let object = self.objects.get(&number)?;
        let (start, end) = object.stream?;
        let raw = &self.b[start..end];
        let Val::Dict(dict) = &object.value else { return None };
        match self.get(dict.get("Filter")) {
            None | Some(Val::Null) => Some(raw.to_vec()),
            Some(Val::Name(name)) if name == "FlateDecode" => Some(inflate(raw)),
            Some(Val::Arr(all)) if all.is_empty() => Some(raw.to_vec()),
            Some(Val::Arr(all)) if all.len() == 1 && self.get(all.first()).is_some_and(|n| n.is_name("FlateDecode")) => Some(inflate(raw)),
            _ => None,
        }
    }

    /// Pages in reading order: (contents, resources).
    fn pages(&self) -> Vec<(Vec<u32>, Dict)> {
        let mut out = Vec::new();
        let mut seen = HashSet::new();
        let mut roots: Vec<(&u32, &Dict)> = self.objects.iter().filter_map(|(n, o)| if let Val::Dict(d) = &o.value { Some((n, d)) } else { None }).collect();
        roots.sort_by_key(|(n, _)| **n);
        for (_, dict) in roots.iter().rev().filter(|(_, d)| d.get("Type").is_some_and(|t| t.is_name("Catalog"))) {
            if let Some(Val::Ref(tree)) = dict.get("Pages") {
                self.walk_pages(*tree, &Dict::new(), &mut seen, &mut out);
            }
        }
        if out.is_empty() {
            for (number, _) in roots.iter().filter(|(_, d)| d.get("Type").is_some_and(|t| t.is_name("Page"))) {
                self.walk_pages(**number, &Dict::new(), &mut seen, &mut out);
            }
        }
        out
    }

    fn walk_pages(&self, node: u32, inherited: &Dict, seen: &mut HashSet<u32>, out: &mut Vec<(Vec<u32>, Dict)>) {
        if !seen.insert(node) || seen.len() > 20_000 {
            return;
        }
        let Some(dict) = self.dict(self.objects.get(&node).map(|o| &o.value)) else { return };
        let resources = self.dict(dict.get("Resources")).unwrap_or(inherited);
        if let Some(Val::Arr(kids)) = self.get(dict.get("Kids")) {
            for kid in kids {
                if let Val::Ref(kid) = kid {
                    self.walk_pages(*kid, resources, seen, out);
                }
            }
            return;
        }
        let contents = match dict.get("Contents") {
            Some(Val::Ref(n)) => match self.get(dict.get("Contents")) {
                Some(Val::Arr(parts)) => refs(parts),
                _ => vec![*n],
            },
            Some(Val::Arr(parts)) => refs(parts),
            _ => Vec::new(),
        };
        out.push((contents, resources.clone()));
    }

    fn font(&self, dict: &Dict) -> Font {
        let wide = dict.get("Subtype").is_some_and(|t| t.is_name("Type0"));
        let map = match dict.get("ToUnicode") {
            Some(Val::Ref(n)) => self.stream(*n).map(|data| unicode_map(&data)),
            _ => None,
        };
        let map = map.filter(|m| !m.is_empty()).or_else(|| {
            let encoding = self.dict(dict.get("Encoding")).filter(|_| !wide)?;
            let Some(Val::Arr(list)) = self.get(encoding.get("Differences")) else { return None };
            let mut named = HashMap::new();
            let mut at = 0u32;
            for item in list {
                match self.get(Some(item)) {
                    Some(Val::Num(n)) => at = *n as u32,
                    Some(Val::Name(name)) => {
                        if let Some(text) = glyph_text(name) {
                            named.insert(at, text);
                        }
                        at = at.wrapping_add(1);
                    }
                    _ => {}
                }
            }
            Some(named)
        });
        let mut widths = HashMap::new();
        let mut default_width = 500.0;
        if wide {
            let inner = match self.get(dict.get("DescendantFonts")) {
                Some(Val::Arr(all)) => self.dict(all.first()),
                _ => None,
            };
            default_width = self.number(inner.and_then(|d| d.get("DW"))).unwrap_or(1000.0);
            if let Some(Val::Arr(list)) = self.get(inner.and_then(|d| d.get("W"))) {
                let mut at = 0;
                // `first [w w w]` or `first last w`
                while let Some(first) = self.number(list.get(at)) {
                    match self.get(list.get(at + 1)) {
                        Some(Val::Arr(each)) => {
                            for (n, w) in each.iter().enumerate() {
                                widths.insert(first as u32 + n as u32, self.number(Some(w)).unwrap_or(default_width));
                            }
                            at += 2;
                        }
                        Some(Val::Num(last)) => {
                            let width = self.number(list.get(at + 2)).unwrap_or(default_width);
                            for n in first as u32..=(*last as u32).min((first as u32).saturating_add(0xFFFF)) {
                                widths.insert(n, width);
                            }
                            at += 3;
                        }
                        _ => break,
                    }
                }
            }
        } else if let Some(Val::Arr(list)) = self.get(dict.get("Widths")) {
            let first = self.number(dict.get("FirstChar")).unwrap_or(0.0) as u32;
            for (n, w) in list.iter().take(256).enumerate() {
                widths.insert(first.saturating_add(n as u32), self.number(Some(w)).unwrap_or(default_width));
            }
        }
        Font { map, wide, widths, default_width }
    }
}

/// Text of a glyph by its name in the font: `A`, `fi`, `quoteright`, `uni0633`.
fn glyph_text(name: &str) -> Option<String> {
    const NAMES: &[(&str, &str)] = &[
        ("space", " "), ("exclam", "!"), ("quotedbl", "\""), ("numbersign", "#"), ("dollar", "$"), ("percent", "%"),
        ("ampersand", "&"), ("quotesingle", "'"), ("parenleft", "("), ("parenright", ")"), ("asterisk", "*"), ("plus", "+"),
        ("comma", ","), ("hyphen", "-"), ("period", "."), ("slash", "/"), ("zero", "0"), ("one", "1"), ("two", "2"),
        ("three", "3"), ("four", "4"), ("five", "5"), ("six", "6"), ("seven", "7"), ("eight", "8"), ("nine", "9"),
        ("colon", ":"), ("semicolon", ";"), ("less", "<"), ("equal", "="), ("greater", ">"), ("question", "?"), ("at", "@"),
        ("bracketleft", "["), ("backslash", "\\"), ("bracketright", "]"), ("underscore", "_"), ("braceleft", "{"),
        ("bar", "|"), ("braceright", "}"), ("asciitilde", "~"), ("quoteleft", "‘"), ("quoteright", "’"),
        ("quotedblleft", "“"), ("quotedblright", "”"), ("endash", "–"), ("emdash", "—"), ("bullet", "•"),
        ("ellipsis", "…"), ("ff", "ff"), ("fi", "fi"), ("fl", "fl"), ("ffi", "ffi"), ("ffl", "ffl"), ("dotlessi", "ı"),
        ("degree", "°"), ("copyright", "©"), ("multiply", "×"), ("minus", "−"),
    ];
    let mut letters = name.chars();
    if let (Some(only), None) = (letters.next(), letters.next()) {
        return Some(only.to_string());
    }
    if let Some((_, text)) = NAMES.iter().find(|(known, _)| *known == name) {
        return Some(text.to_string());
    }
    let hex = name.strip_prefix("uni").or_else(|| name.strip_prefix('u'))?;
    char::from_u32(u32::from_str_radix(hex.get(..hex.len().min(6))?, 16).ok()?).map(String::from)
}

fn refs(items: &[Val]) -> Vec<u32> {
    items.iter().filter_map(|v| if let Val::Ref(n) = v { Some(*n) } else { None }).collect()
}

/// The number in `12 0 obj`, reading back from `obj`.
fn object_number(b: &[u8], at: usize) -> Option<u32> {
    fn digits_before(b: &[u8], mut end: usize) -> Option<(usize, u32)> {
        while end > 0 && is_space(b[end - 1]) {
            end -= 1;
        }
        let mut start = end;
        while start > 0 && b[start - 1].is_ascii_digit() && end - start < 10 {
            start -= 1;
        }
        Some((start, std::str::from_utf8(&b[start..end]).ok()?.parse().ok()?))
    }
    let (generation_at, _) = digits_before(b, at)?;
    if generation_at == 0 || !is_space(b[generation_at - 1]) {
        return None;
    }
    digits_before(b, generation_at).map(|(_, number)| number)
}

fn code(bytes: &[u8]) -> u32 {
    bytes.iter().fold(0u32, |n, b| n << 8 | u32::from(*b))
}

fn utf16(bytes: &[u8]) -> String {
    let units: Vec<u16> = bytes.chunks(2).map(|c| u16::from_be_bytes([c[0], *c.get(1).unwrap_or(&0)])).collect();
    String::from_utf16_lossy(&units)
}

/// `beginbfchar` / `beginbfrange` tables of a ToUnicode CMap.
fn unicode_map(data: &[u8]) -> HashMap<u32, String> {
    let mut map = HashMap::new();
    let mut lexer = Lexer::new(data, 0);
    let mut stack: Vec<Val> = Vec::new();
    while let Some(value) = lexer.next(0) {
        let Val::Op(op) = &value else {
            stack.push(value);
            continue;
        };
        match op.as_str() {
            "endbfchar" => {
                for pair in stack.chunks(2) {
                    if let [Val::Str(from), Val::Str(to)] = pair {
                        map.insert(code(from), utf16(to));
                    }
                }
            }
            "endbfrange" => {
                for triple in stack.chunks(3) {
                    let [Val::Str(from), Val::Str(to), target] = triple else { continue };
                    let (from, to) = (code(from), code(to));
                    for n in from..=to.min(from.saturating_add(0xFFFF)) {
                        let step = (n - from) as usize;
                        match target {
                            Val::Str(first) => {
                                let mut first = first.clone();
                                if let [.., high, low] = first.as_mut_slice() {
                                    let unit = u16::from_be_bytes([*high, *low]).wrapping_add(step as u16);
                                    [*high, *low] = unit.to_be_bytes();
                                }
                                map.insert(n, utf16(&first));
                            }
                            Val::Arr(each) => {
                                if let Some(Val::Str(text)) = each.get(step) {
                                    map.insert(n, utf16(text));
                                }
                            }
                            _ => {}
                        }
                    }
                }
            }
            _ => {}
        }
        stack.clear();
    }
    map
}

/// Text of PDF strings outside fonts (`ActualText`): UTF-16 or one byte each.
fn text_string(bytes: &[u8]) -> String {
    match bytes.strip_prefix(&[0xFE, 0xFF]) {
        Some(wide) => utf16(wide),
        None => bytes.iter().map(|b| *b as char).collect(),
    }
}

/// `[a b c d e f]` of the PDF imaging model.
type Matrix = [f64; 6];
const IDENTITY: Matrix = [1.0, 0.0, 0.0, 1.0, 0.0, 0.0];

/// `m` applied first, then `n`.
fn times(m: &Matrix, n: &Matrix) -> Matrix {
    [
        m[0] * n[0] + m[1] * n[2],
        m[0] * n[1] + m[1] * n[3],
        m[2] * n[0] + m[3] * n[2],
        m[2] * n[1] + m[3] * n[3],
        m[4] * n[0] + m[5] * n[2] + n[4],
        m[4] * n[1] + m[5] * n[3] + n[5],
    ]
}

fn matrix(args: &[Val]) -> Option<Matrix> {
    let mut m = IDENTITY;
    if args.len() != 6 {
        return None;
    }
    for (slot, value) in m.iter_mut().zip(args) {
        *slot = value.num()?;
    }
    Some(m)
}

/// One drawn glyph with its place on the page.
#[derive(Debug, Clone)]
struct Glyph {
    x: f64,
    end: f64,
    y: f64,
    size: f64,
    text: String,
}

#[derive(Clone)]
struct State<'f> {
    ctm: Matrix,
    font: Option<&'f Font>,
    size: f64,
    leading: f64,
    char_space: f64,
    word_space: f64,
    stretch: f64,
}

/// `ActualText` gives the words of a marked part; its glyphs only give the place.
struct Mark {
    actual: Option<String>,
    drawn: bool,
}

struct Page<'d, 'a> {
    doc: &'d Doc<'a>,
    glyphs: Vec<Glyph>,
    size: usize,
    marks: Vec<Mark>,
}

impl Page<'_, '_> {
    fn show(&mut self, bytes: &[u8], state: &State, tm: &mut Matrix) {
        let Some(font) = state.font else { return };
        for c in bytes.chunks(if font.wide { 2 } else { 1 }) {
            let number = code(c);
            let text = match &font.map {
                Some(map) => map.get(&number).cloned().or_else(|| (!font.wide && c[0] > b' ').then(|| (c[0] as char).to_string())),
                // Glyph numbers without a table say nothing.
                None if font.wide => None,
                None => Some((c[0] as char).to_string()),
            };
            let width = font.widths.get(&number).copied().unwrap_or(font.default_width) / 1000.0 * state.size;
            let place = times(tm, &state.ctm);
            let word = if !font.wide && c[0] == b' ' { state.word_space } else { 0.0 };
            *tm = times(&[1.0, 0.0, 0.0, 1.0, (width + state.char_space + word) * state.stretch, 0.0], tm);
            let scale = (place[0].hypot(place[1]), place[2].hypot(place[3]));
            let end = place[4] + width * state.stretch * scale.0;
            if let Some(mark) = self.marks.iter_mut().find(|m| m.actual.is_some()) {
                if mark.drawn {
                    if let Some(last) = self.glyphs.last_mut() {
                        last.x = last.x.min(place[4]);
                        last.end = last.end.max(end);
                    }
                    continue;
                }
                mark.drawn = true;
                let text = mark.actual.clone().unwrap_or_default();
                self.push(Glyph { x: place[4], end, y: place[5], size: state.size.abs() * scale.1, text });
            } else if let Some(text) = text {
                self.push(Glyph { x: place[4], end, y: place[5], size: state.size.abs() * scale.1, text });
            }
        }
    }

    fn push(&mut self, glyph: Glyph) {
        self.size += glyph.text.len();
        self.glyphs.push(glyph);
    }

    fn run(&mut self, content: &[u8], resources: &Dict, ctm: Matrix, depth: usize) {
        let doc = self.doc;
        let mut fonts: HashMap<String, Font> = HashMap::new();
        if let Some(all) = doc.dict(resources.get("Font")) {
            for (name, font) in all {
                if let Some(dict) = doc.dict(Some(font)) {
                    fonts.insert(name.clone(), doc.font(dict));
                }
            }
        }
        let mut state = State { ctm, font: None, size: 1.0, leading: 0.0, char_space: 0.0, word_space: 0.0, stretch: 1.0 };
        let mut saved: Vec<State> = Vec::new();
        let (mut tm, mut line) = (IDENTITY, IDENTITY);
        let mut lexer = Lexer::new(content, 0);
        let mut args: Vec<Val> = Vec::new();
        while let Some(value) = lexer.next(0) {
            if self.size > MAX_TEXT {
                return;
            }
            let Val::Op(op) = &value else {
                args.push(value);
                continue;
            };
            let number = |n: usize| args.get(n).and_then(Val::num).unwrap_or(0.0);
            let shift = |line: &mut Matrix, x: f64, y: f64| *line = times(&[1.0, 0.0, 0.0, 1.0, x, y], line);
            match (op.as_str(), args.as_slice()) {
                ("q", _) if saved.len() < 200 => saved.push(state.clone()),
                ("Q", _) => state = saved.pop().unwrap_or(state),
                ("cm", m) => {
                    if let Some(m) = matrix(m) {
                        state.ctm = times(&m, &state.ctm);
                    }
                }
                ("BT", _) => (tm, line) = (IDENTITY, IDENTITY),
                ("Tf", [Val::Name(name), size]) => {
                    state.font = fonts.get(name);
                    state.size = size.num().unwrap_or(1.0);
                }
                ("TL", _) => state.leading = number(0),
                ("Tc", _) => state.char_space = number(0),
                ("Tw", _) => state.word_space = number(0),
                ("Tz", _) => state.stretch = number(0) / 100.0,
                ("Tm", m) => {
                    if let Some(m) = matrix(m) {
                        (tm, line) = (m, m);
                    }
                }
                ("Td" | "TD", _) => {
                    if op == "TD" {
                        state.leading = -number(1);
                    }
                    shift(&mut line, number(0), number(1));
                    tm = line;
                }
                ("T*", _) => {
                    shift(&mut line, 0.0, -state.leading);
                    tm = line;
                }
                ("Tj", [Val::Str(text)]) => self.show(text, &state, &mut tm),
                ("'", [Val::Str(text)]) | ("\"", [_, _, Val::Str(text)]) => {
                    if op == "\"" {
                        (state.word_space, state.char_space) = (number(0), number(1));
                    }
                    shift(&mut line, 0.0, -state.leading);
                    tm = line;
                    self.show(text, &state, &mut tm);
                }
                ("TJ", [Val::Arr(parts)]) => {
                    for part in parts {
                        match part {
                            Val::Str(text) => self.show(text, &state, &mut tm),
                            Val::Num(gap) => shift(&mut tm, -gap / 1000.0 * state.size * state.stretch, 0.0),
                            _ => {}
                        }
                    }
                }
                ("BMC", _) => self.marks.push(Mark { actual: None, drawn: false }),
                ("BDC", [_, props]) => {
                    let props = match props {
                        Val::Name(name) => doc.dict(resources.get("Properties")).and_then(|all| doc.dict(all.get(name))),
                        other => doc.dict(Some(other)),
                    };
                    let actual = match props.and_then(|d| doc.get(d.get("ActualText"))) {
                        Some(Val::Str(text)) => Some(text_string(text)),
                        _ => None,
                    };
                    self.marks.push(Mark { actual, drawn: false });
                }
                ("EMC", _) => {
                    self.marks.pop();
                }
                ("Do", [Val::Name(name)]) if depth < 6 => {
                    let form = doc.dict(resources.get("XObject")).and_then(|all| all.get(name));
                    if let (Some(Val::Ref(n)), Some(dict)) = (form, doc.dict(form)) {
                        if dict.get("Subtype").is_some_and(|t| t.is_name("Form")) {
                            let own = doc.dict(dict.get("Resources")).unwrap_or(resources);
                            let m = match doc.get(dict.get("Matrix")) {
                                Some(Val::Arr(m)) => matrix(m).unwrap_or(IDENTITY),
                                _ => IDENTITY,
                            };
                            if let Some(data) = doc.stream(*n) {
                                self.run(&data, own, times(&m, &state.ctm), depth + 1);
                            }
                        }
                    }
                }
                ("ID", _) => {
                    // The bytes of an inline image are not page content.
                    let mut end = find(content, lexer.i, b"EI");
                    while let Some(at) = end {
                        let alone = is_space(content[at - 1]) && content.get(at + 2).is_none_or(|c| is_space(*c));
                        if alone {
                            break;
                        }
                        end = find(content, at + 2, b"EI");
                    }
                    lexer.i = end.map_or(content.len(), |at| at + 2);
                }
                _ => {}
            }
            args.clear();
        }
    }

    /// Glyphs to lines, in the order the page draws them.
    fn text(self) -> String {
        let mut lines: Vec<Vec<Glyph>> = Vec::new();
        for glyph in self.glyphs {
            match lines.last_mut() {
                Some(line) if line.last().is_some_and(|g| (g.y - glyph.y).abs() <= g.size.max(glyph.size) * 0.4) => line.push(glyph),
                _ => lines.push(vec![glyph]),
            }
        }
        let count = |wanted| lines.iter().flatten().filter(|g| side(&g.text) == wanted).count();
        let page_rtl = count(Side::Right) > count(Side::Left);
        let lines = lines.into_iter().map(|line| line_text(line, page_rtl)).filter(|line| !line.is_empty());
        lines.collect::<Vec<_>>().join("\n")
    }
}

#[derive(Clone, Copy, PartialEq)]
enum Side {
    Right,
    Left,
    Digit,
    Neutral,
    Space,
}

fn side(text: &str) -> Side {
    let mut side = if text.trim().is_empty() { Side::Space } else { Side::Neutral };
    for c in text.chars() {
        match c {
            '0'..='9' | '\u{660}'..='\u{669}' | '\u{6F0}'..='\u{6F9}' => side = Side::Digit,
            '\u{590}'..='\u{8FF}' | '\u{FB1D}'..='\u{FDFF}' | '\u{FE70}'..='\u{FEFC}' if c.is_alphabetic() => return Side::Right,
            _ if c.is_alphabetic() => return Side::Left,
            _ => {}
        }
    }
    side
}

/// One line in reading order. Persian glyphs are usually drawn from left to
/// right, so their order comes from their places, not from the file.
fn line_text(mut glyphs: Vec<Glyph>, page_rtl: bool) -> String {
    let rtl = glyphs.iter().any(|g| side(&g.text) == Side::Right);
    if rtl {
        glyphs.sort_by(|a, b| a.x.total_cmp(&b.x));
    }
    let mut parts: Vec<String> = Vec::new();
    let mut last_end = f64::NAN;
    for glyph in glyphs {
        let gap = glyph.x - last_end;
        // Vowel marks have no width and sit on their letter.
        let blank = |text: Option<&str>| text.is_some_and(|t| t.starts_with(char::is_whitespace));
        if gap > glyph.size * 1.5 {
            parts.push("\t".into());
        } else if (gap > glyph.size * 0.16 || gap < -glyph.size) && !blank(parts.last().map(String::as_str)) && !blank(Some(&glyph.text)) {
            parts.push(" ".into());
        }
        last_end = glyph.end;
        parts.push(plain_letters(&glyph.text));
    }
    if rtl {
        parts = reading_order(parts, page_rtl);
    }
    let text: String = parts.concat();
    let mut out = String::with_capacity(text.len());
    for (n, cell) in text.split('\t').map(str::trim).filter(|cell| !cell.is_empty()).enumerate() {
        if n > 0 {
            out.push('\t');
        }
        out.push_str(&cell.split_whitespace().collect::<Vec<_>>().join(" "));
    }
    out
}

/// From the order on the page (left to right) to the order of reading.
fn reading_order(mut parts: Vec<String>, page_rtl: bool) -> Vec<String> {
    let count = |wanted| parts.iter().filter(|p| side(p) == wanted).count();
    let base_rtl = page_rtl || count(Side::Right) >= count(Side::Left);
    if base_rtl {
        parts.reverse();
    }
    let sides: Vec<Side> = parts.iter().map(|p| side(p)).collect();
    let turned = |s: Side| if base_rtl { matches!(s, Side::Left | Side::Digit) } else { s == Side::Right };
    let mut at = 0;
    while at < parts.len() {
        if !turned(sides[at]) {
            at += 1;
            continue;
        }
        // Extend over what lies between two parts of the same direction.
        let (mut end, mut look, mut words, mut gap) = (at, at + 1, sides[at] != Side::Digit, false);
        while look < parts.len() && (turned(sides[look]) || matches!(sides[look], Side::Neutral | Side::Space)) {
            // After Persian letters only these marks keep two numbers together.
            gap |= !turned(sides[look]) && !(look == end + 1 && matches!(parts[look].as_str(), "," | "." | ":" | "/" | "٬" | "٫"));
            if turned(sides[look]) {
                words |= sides[look] != Side::Digit;
                // Two numbers with something else between them stay in the outer order.
                if gap && !words {
                    break;
                }
                end = look;
                gap = false;
            }
            look += 1;
        }
        parts[at..=end].reverse();
        at = end + 1;
    }
    // Some programs store the drawn shape of a bracket, others its meaning.
    // A line that closes before it opens has the shapes.
    const PAIRS: [(&str, &str); 4] = [("(", ")"), ("[", "]"), ("«", "»"), ("{", "}")];
    for (open, close) in PAIRS {
        let place = |wanted| parts.iter().position(|p| p == wanted);
        if place(close).zip(place(open)).is_some_and(|(c, o)| c < o) {
            for part in parts.iter_mut().filter(|p| *p == open || *p == close) {
                *part = if part == open { close } else { open }.to_string();
            }
        }
    }
    parts
}

/// Shaped letters (`ﺳ`) back to plain ones (`س`), so the words can be searched.
fn plain_letters(text: &str) -> String {
    const FORMS: &[(u32, u32, &str)] = &[
        (0xFB00, 1, "ff"), (0xFB01, 1, "fi"), (0xFB02, 1, "fl"), (0xFB03, 1, "ffi"), (0xFB04, 1, "ffl"),
        (0xFB56, 4, "پ"), (0xFB7A, 4, "چ"), (0xFB8A, 2, "ژ"), (0xFB8E, 4, "ک"), (0xFB92, 4, "گ"), (0xFBFC, 4, "ی"),
        (0xFE80, 1, "ء"), (0xFE81, 2, "آ"), (0xFE83, 2, "أ"), (0xFE85, 2, "ؤ"), (0xFE87, 2, "إ"), (0xFE89, 4, "ئ"),
        (0xFE8D, 2, "ا"), (0xFE8F, 4, "ب"), (0xFE93, 2, "ة"), (0xFE95, 4, "ت"), (0xFE99, 4, "ث"), (0xFE9D, 4, "ج"),
        (0xFEA1, 4, "ح"), (0xFEA5, 4, "خ"), (0xFEA9, 2, "د"), (0xFEAB, 2, "ذ"), (0xFEAD, 2, "ر"), (0xFEAF, 2, "ز"),
        (0xFEB1, 4, "س"), (0xFEB5, 4, "ش"), (0xFEB9, 4, "ص"), (0xFEBD, 4, "ض"), (0xFEC1, 4, "ط"), (0xFEC5, 4, "ظ"),
        (0xFEC9, 4, "ع"), (0xFECD, 4, "غ"), (0xFED1, 4, "ف"), (0xFED5, 4, "ق"), (0xFED9, 4, "ك"), (0xFEDD, 4, "ل"),
        (0xFEE1, 4, "م"), (0xFEE5, 4, "ن"), (0xFEE9, 4, "ه"), (0xFEED, 2, "و"), (0xFEEF, 2, "ى"), (0xFEF1, 4, "ي"),
        (0xFEF5, 2, "لآ"), (0xFEF7, 2, "لأ"), (0xFEF9, 2, "لإ"), (0xFEFB, 2, "لا"),
    ];
    let mut out = String::with_capacity(text.len());
    for c in text.chars().filter(|c| *c == '\t' || !c.is_control()) {
        let n = c as u32;
        match FORMS.iter().find(|(first, count, _)| (*first..first + count).contains(&n)) {
            Some((_, _, plain)) => out.push_str(plain),
            None => out.push(if c == '\t' { ' ' } else { c }),
        }
    }
    out
}

/// Readable text of a PDF, pages separated by an empty line.
pub fn text(bytes: &[u8]) -> Result<String, String> {
    if !bytes[..bytes.len().min(1024)].windows(5).any(|w| w == b"%PDF-") {
        return Err("This PDF file is not valid".into());
    }
    let encrypted = find(bytes, 0, b"/Encrypt").is_some_and(|at| bytes.get(at + 8).is_some_and(|c| is_space(*c) || *c == b'<'));
    if encrypted {
        return Err("This PDF is encrypted, so its text cannot be read".into());
    }
    let doc = Doc::load(bytes);
    let mut pages = Vec::new();
    let mut size = 0;
    for (contents, resources) in doc.pages() {
        let mut data = Vec::new();
        for part in contents {
            data.extend(doc.stream(part).unwrap_or_default());
            data.push(b'\n');
        }
        let mut page = Page { doc: &doc, glyphs: Vec::new(), size: 0, marks: Vec::new() };
        page.run(&data, &resources, IDENTITY, 0);
        let text = page.text();
        if !text.is_empty() {
            size += text.len();
            pages.push(text);
        }
        if size > MAX_TEXT {
            break;
        }
    }
    if pages.is_empty() {
        return Err("No text found in this PDF. The pages are probably scanned images (send a picture of the page to a model that can see images)".into());
    }
    Ok(pages.join("\n\n"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use flate2::{write::ZlibEncoder, Compression};
    use std::io::Write as _;

    fn deflate(data: &str) -> Vec<u8> {
        let mut z = ZlibEncoder::new(Vec::new(), Compression::default());
        z.write_all(data.as_bytes()).unwrap();
        z.finish().unwrap()
    }

    fn object(out: &mut Vec<u8>, number: u32, dict: &str, stream: Option<Vec<u8>>) {
        out.extend(format!("{number} 0 obj\n{dict}\n").bytes());
        if let Some(data) = stream {
            out.extend(b"stream\r\n");
            out.extend(data);
            out.extend(b"\nendstream\n");
        }
        out.extend(b"endobj\n");
    }

    /// Two pages (the second object comes first in the file), an embedded font
    /// with a table, a plain font, and dictionaries packed in an object stream.
    fn sample() -> Vec<u8> {
        let mut b = b"%PDF-1.7\n%\xE2\xE3\n".to_vec();
        let page_two = "BT /F1 12 Tf 1 0 0 1 10 700 Tm [(Sec) 20 (ond) -300 (page)] TJ T* (Wor(l)d \\101) Tj ET";
        let page_one = "/Artifact BMC EMC q BT /F9 12 Tf 1 0 0 1 10 700 Tm <000100020003> Tj 1 0 0 1 60 700 Tm <0001> Tj 0 -14 Td <0003> Tj ET Q /Span <</ActualText <FEFF0041>>> BDC BT /F9 9 Tf <0002> Tj ET EMC";
        object(&mut b, 4, "<< /Filter /FlateDecode >>", Some(deflate(page_two)));
        object(&mut b, 3, "<< /Filter [/FlateDecode] >>", Some(deflate(page_one)));
        let cmap = "/CIDInit /ProcSet findresource begin 1 begincodespacerange <0000> <FFFF> endcodespacerange 1 beginbfchar <0001> <0633> endbfchar 1 beginbfrange <0002> <0003> <0644> endbfrange endcmap";
        object(&mut b, 9, "<< /Filter /FlateDecode >>", Some(deflate(cmap)));
        let packed = [
            (1, "<< /Type /Catalog /Pages 2 0 R >>"),
            (2, "<< /Type /Pages /Kids [6 0 R 7 0 R] /Count 2 /Resources << /Font 8 0 R >> >>"),
            (6, "<< /Type /Page /Parent 2 0 R /Contents 3 0 R >>"),
            (7, "<< /Type /Page /Parent 2 0 R /Contents [4 0 R] >>"),
            (8, "<< /F1 << /Subtype /TrueType /Encoding << /Differences [65 /fi /uni0634] >> >> /F9 << /Subtype /Type0 /ToUnicode 9 0 R >> >>"),
        ];
        let (mut head, mut body) = (String::new(), String::new());
        for (number, text) in packed {
            head.push_str(&format!("{number} {} ", body.len()));
            body.push_str(text);
            body.push(' ');
        }
        let dict = format!("<< /Type /ObjStm /N {} /First {} /Filter /FlateDecode >>", packed.len(), head.len());
        object(&mut b, 5, &dict, Some(deflate(&(head + &body))));
        b.extend(b"%%EOF");
        b
    }

    #[test]
    fn pages_fonts_and_packed_objects() {
        assert_eq!(text(&sample()).unwrap(), "س ملس\nم\nA\n\nSecond page Wor(l)d fi");
    }

    #[test]
    fn a_persian_line_is_read_from_right_to_left() {
        // «قیمت iPhone 15 (نو) ۱٬۲۵۰ است.» as drawn: from left to right.
        let drawn = [".", "ت", "س", "ا", " ", "۱", "٬", "۲", "۵", "۰", " ", "(", "و", "ن", ")", " ", "i", "P", "h", " ", "1", "5", " ", "ت", "م", "ی", "ق"];
        for swap in [false, true] {
            let parts = drawn.iter().map(|p| match *p {
                "(" if swap => ")".to_string(),
                ")" if swap => "(".to_string(),
                other => other.to_string(),
            });
            assert_eq!(reading_order(parts.collect(), true).concat(), "قیمت iPh 15 (نو) ۱٬۲۵۰ است.");
        }
        let phone = ["3", "3", " ", "5", "5", "-", "0", "2", " ", "ن"].map(String::from).to_vec();
        assert_eq!(reading_order(phone, true).concat(), "ن 02-55 33");
        let english = ["i", "s", " ", "م", "ل", "س", " ", "o", "k"].map(String::from).to_vec();
        assert_eq!(reading_order(english, false).concat(), "is سلم ok");
    }

    #[test]
    fn damaged_files_do_not_panic() {
        let whole = sample();
        for cut in 0..whole.len() {
            let _ = text(&whole[..cut]);
        }
        for at in 0..whole.len() {
            let mut bad = whole.clone();
            bad[at] ^= 0x55;
            let _ = text(&bad);
        }
        assert!(text(&vec![0xFF; 4096]).is_err());
        assert!(text(&[b"%PDF-1.4\n1 0 obj ".to_vec(), vec![b'['; 100_000]].concat()).is_err());
    }

    #[test]
    fn encrypted_files_are_refused() {
        let error = text(b"%PDF-1.4\ntrailer << /Encrypt 5 0 R >>").unwrap_err();
        assert!(error.contains("encrypted"), "{error}");
    }
}
