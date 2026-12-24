//! Plain text of Office Open XML files (docx, xlsx). No system tools, no network.

use regex::Regex;
use std::collections::HashMap;
use std::io::{Cursor, Read as _};
use std::sync::OnceLock;

/// One part may not unpack to more than this, so a crafted file cannot fill the memory.
const MAX_PART: u64 = 64 * 1024 * 1024;
const MAX_TEXT: usize = 400_000;

struct Office<'a> {
    zip: zip::ZipArchive<Cursor<&'a [u8]>>,
}

impl<'a> Office<'a> {
    fn open(bytes: &'a [u8]) -> Result<Self, String> {
        let zip = zip::ZipArchive::new(Cursor::new(bytes)).map_err(|e| format!("The file is damaged or is not a real docx/xlsx: {e}"))?;
        Ok(Office { zip })
    }

    fn part(&mut self, name: &str) -> Option<String> {
        let mut data = Vec::new();
        self.zip.by_name(name).ok()?.take(MAX_PART).read_to_end(&mut data).ok()?;
        Some(String::from_utf8_lossy(&data).into_owned())
    }
}

enum Xml<'a> {
    /// Tag name, attributes, `/>`.
    Open(&'a str, &'a str, bool),
    Close(&'a str),
    Text(String),
}

/// Tags and texts in order. Comments, declarations and prefixes such as `w:` are left out.
fn xml(text: &str) -> impl Iterator<Item = Xml<'_>> {
    let mut rest = text;
    std::iter::from_fn(move || loop {
        if rest.is_empty() {
            return None;
        }
        let Some(inside) = rest.strip_prefix('<') else {
            let end = rest.find('<').unwrap_or(rest.len());
            let (piece, tail) = rest.split_at(end);
            rest = tail;
            return Some(Xml::Text(unescape_xml(piece)));
        };
        let closer = if inside.starts_with("!--") { "-->" } else { ">" };
        let end = inside.find(closer)?;
        let tag = &inside[..end];
        rest = &inside[end + closer.len()..];
        if tag.starts_with(['!', '?']) {
            continue;
        }
        let local = |name: &'_ str| name.rfind(':').map_or(0, |p| p + 1);
        if let Some(name) = tag.strip_prefix('/') {
            let name = name.trim_end();
            return Some(Xml::Close(&name[local(name)..]));
        }
        let (tag, empty) = tag.strip_suffix('/').map_or((tag, false), |t| (t, true));
        let name = tag.split(char::is_whitespace).next().unwrap_or("");
        return Some(Xml::Open(&name[local(name)..], &tag[name.len()..], empty));
    })
}

fn attr(attrs: &str, name: &str) -> Option<String> {
    let mut rest = attrs;
    while let Some(at) = rest.find(name) {
        let alone = rest[..at].ends_with([' ', '\n', '\r', '\t', ':']);
        let after = &rest[at + name.len()..];
        if let Some(value) = after.trim_start().strip_prefix('=').filter(|_| alone) {
            let value = value.trim_start();
            let quote = value.chars().next().filter(|c| matches!(c, '"' | '\''))?;
            return value[1..].split(quote).next().map(unescape_xml);
        }
        rest = after;
    }
    None
}

fn unescape_xml(s: &str) -> String {
    if !s.contains('&') {
        return s.to_string();
    }
    static ENTITY: OnceLock<Regex> = OnceLock::new();
    ENTITY
        .get_or_init(|| Regex::new(r"&(#x[0-9A-Fa-f]+|#[0-9]+|lt|gt|quot|apos|amp);").expect("valid pattern"))
        .replace_all(s, |found: &regex::Captures| match &found[1] {
            "lt" => "<".to_string(),
            "gt" => ">".to_string(),
            "quot" => "\"".to_string(),
            "apos" => "'".to_string(),
            "amp" => "&".to_string(),
            number => {
                let code = match number.strip_prefix("#x") {
                    Some(hex) => u32::from_str_radix(hex, 16).ok(),
                    None => number[1..].parse().ok(),
                };
                code.and_then(char::from_u32).map(String::from).unwrap_or_default()
            }
        })
        .into_owned()
}

/// docx: the text of `word/document.xml`; table rows become `a | b | c`.
pub fn docx_text(bytes: &[u8]) -> Result<String, String> {
    let doc = Office::open(bytes)?.part("word/document.xml").ok_or("word/document.xml is missing from the file (not a valid docx)")?;
    let mut out = String::new();
    let mut in_text = false;
    let mut cells = 0usize;
    // Word stores a second copy of text boxes for old versions.
    let mut skipped = 0usize;
    for item in xml(&doc) {
        match item {
            Xml::Open("Fallback", _, false) => skipped += 1,
            Xml::Close("Fallback") => skipped = skipped.saturating_sub(1),
            _ if skipped > 0 => {}
            Xml::Open("t", _, empty) => in_text = !empty,
            Xml::Close("t") => in_text = false,
            Xml::Text(text) if in_text => out.push_str(&text),
            Xml::Open("tab", _, _) if out.ends_with(|c| c != '\n') => out.push('\t'),
            Xml::Open("br" | "cr", _, _) => out.push('\n'),
            Xml::Open("tc", _, false) => cells += 1,
            Xml::Close("p") if cells > 0 => out.push(' '),
            Xml::Close("p") => out.push('\n'),
            Xml::Close("tc") => {
                cells = cells.saturating_sub(1);
                out.truncate(out.trim_end().len());
                out.push_str(" | ");
            }
            Xml::Close("tr") => {
                out.truncate(out.trim_end_matches([' ', '|']).len());
                out.push(if cells > 0 { ' ' } else { '\n' });
            }
            _ => {}
        }
        if out.len() > MAX_TEXT {
            break;
        }
    }
    let lines: Vec<&str> = out.lines().map(str::trim_end).filter(|line| !line.trim().is_empty()).collect();
    if lines.is_empty() {
        return Err("No text found in this docx (it is probably an image or a scan)".into());
    }
    Ok(lines.join("\n"))
}

/// Column number of a cell address: `B7` -> 1.
fn column(address: &str) -> Option<usize> {
    let letters = address.bytes().take_while(u8::is_ascii_uppercase).take(3);
    letters.fold(None, |n, c| Some(n.map_or(0, |n: usize| (n + 1) * 26) + usize::from(c - b'A')))
}

/// Every string of `xl/sharedStrings.xml`; cells refer to them by number.
fn shared_strings(xml_text: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut current = String::new();
    let (mut in_text, mut phonetic) = (false, false);
    for item in xml(xml_text) {
        match item {
            Xml::Open("si", _, empty) => {
                current.clear();
                if empty {
                    out.push(String::new());
                }
            }
            Xml::Close("si") => out.push(std::mem::take(&mut current)),
            Xml::Open("rPh", _, false) => phonetic = true,
            Xml::Close("rPh") => phonetic = false,
            Xml::Open("t", _, empty) => in_text = !empty && !phonetic,
            Xml::Close("t") => in_text = false,
            Xml::Text(text) if in_text => current.push_str(&text),
            _ => {}
        }
    }
    out
}

/// Rows of one sheet, cells separated by a tab and kept in their column.
fn sheet_rows(sheet: &str, shared: &[String], out: &mut String) {
    let mut row: Vec<String> = Vec::new();
    let mut kind = String::new();
    let mut value = String::new();
    let (mut at, mut in_value) = (0usize, false);
    for item in xml(sheet) {
        match item {
            Xml::Open("row", _, _) => row.clear(),
            Xml::Open("c", attrs, empty) => {
                at = attr(attrs, "r").and_then(|r| column(&r)).unwrap_or(row.len()).min(16_384);
                kind = attr(attrs, "t").unwrap_or_default();
                value.clear();
                if empty {
                    kind.clear();
                }
            }
            Xml::Open("v" | "t", _, empty) => in_value = !empty,
            Xml::Close("v" | "t") => in_value = false,
            Xml::Text(text) if in_value => value.push_str(&text),
            Xml::Close("c") => {
                let text = match kind.as_str() {
                    "s" => value.trim().parse::<usize>().ok().and_then(|n| shared.get(n)).cloned().unwrap_or_default(),
                    "b" => if value.trim() == "1" { "TRUE" } else { "FALSE" }.to_string(),
                    _ => value.clone(),
                };
                if !text.is_empty() {
                    if row.len() <= at {
                        row.resize(at + 1, String::new());
                    }
                    row[at] = text.replace(['\n', '\r', '\t'], " ");
                }
            }
            Xml::Close("row") if !row.is_empty() => {
                out.push_str(&row.join("\t"));
                out.push('\n');
                if out.len() > MAX_TEXT {
                    return;
                }
            }
            _ => {}
        }
    }
}

/// xlsx: every sheet under its name, one line per row.
pub fn xlsx_text(bytes: &[u8]) -> Result<String, String> {
    let mut office = Office::open(bytes)?;
    let shared = office.part("xl/sharedStrings.xml").map(|text| shared_strings(&text)).unwrap_or_default();
    let mut targets: HashMap<String, String> = HashMap::new();
    for item in xml(&office.part("xl/_rels/workbook.xml.rels").unwrap_or_default()) {
        if let Xml::Open("Relationship", attrs, _) = item {
            if let (Some(id), Some(target)) = (attr(attrs, "Id"), attr(attrs, "Target")) {
                targets.insert(id, target);
            }
        }
    }
    let mut sheets: Vec<(String, String)> = Vec::new();
    for item in xml(&office.part("xl/workbook.xml").unwrap_or_default()) {
        if let Xml::Open("sheet", attrs, _) = item {
            let target = attr(attrs, "id").and_then(|id| targets.get(&id));
            if let (Some(name), Some(target)) = (attr(attrs, "name"), target) {
                let path = target.strip_prefix('/').map_or_else(|| format!("xl/{target}"), str::to_string);
                sheets.push((name, path));
            }
        }
    }
    if sheets.is_empty() {
        let mut names: Vec<String> = office.zip.file_names().filter(|n| n.starts_with("xl/worksheets/sheet")).map(str::to_string).collect();
        names.sort();
        sheets = names.into_iter().map(|path| (path.clone(), path)).collect();
    }
    let mut out = String::new();
    for (name, path) in sheets {
        let Some(sheet) = office.part(&path) else { continue };
        let mut rows = String::new();
        sheet_rows(&sheet, &shared, &mut rows);
        if !rows.is_empty() {
            out.push_str(&format!("## {name}\n{rows}\n"));
        }
        if out.len() > MAX_TEXT {
            break;
        }
    }
    if out.is_empty() {
        return Err("No text found in this xlsx".into());
    }
    Ok(out.trim_end().to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write as _;

    fn office(parts: &[(&str, &str)]) -> Vec<u8> {
        let mut zip = zip::ZipWriter::new(Cursor::new(Vec::new()));
        for (i, (name, data)) in parts.iter().enumerate() {
            // Stored and compressed parts both occur in real files.
            let method = if i % 2 == 0 { zip::CompressionMethod::Deflated } else { zip::CompressionMethod::Stored };
            zip.start_file(*name, zip::write::SimpleFileOptions::default().compression_method(method)).unwrap();
            zip.write_all(data.as_bytes()).unwrap();
        }
        zip.finish().unwrap().into_inner()
    }

    #[test]
    fn docx_keeps_spaces_and_tables_and_shows_no_markup() {
        let xml = r#"<?xml version="1.0"?><w:document><w:body><w:p><w:pPr><w:tabs><w:tab w:val="left" w:pos="1"/></w:tabs></w:pPr><w:r><w:t>سلام</w:t></w:r><w:r><w:t xml:space="preserve"> </w:t></w:r><w:r><w:t>دنیا &amp; &#1587;</w:t></w:r><w:r><w:tab/><w:t>بعد</w:t><w:br/><w:t>خط دوم</w:t></w:r></w:p><w:tbl><w:tblPr/><w:tr><w:tc><w:p><w:r><w:t>نام</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>سن</w:t></w:r></w:p></w:tc></w:tr><w:tr><w:tc><w:p><w:r><w:t>علی</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>۳۰</w:t></w:r></w:p></w:tc></w:tr></w:tbl><w:p><w:r><w:t>پایان</w:t></w:r></w:p></w:body></w:document>"#;
        let text = docx_text(&office(&[("word/document.xml", xml)])).unwrap();
        assert_eq!(text, "سلام دنیا & س\tبعد\nخط دوم\nنام | سن\nعلی | ۳۰\nپایان");
    }

    #[test]
    fn xlsx_shows_the_words_of_cells_not_their_numbers() {
        let parts = [
            ("xl/sharedStrings.xml", "<sst><si><t>نام</t></si><si><r><t>شهر </t></r><r><t>من</t></r></si></sst>"),
            ("xl/workbook.xml", r#"<workbook><sheets><sheet name="فروش" sheetId="1" r:id="rId7"/></sheets></workbook>"#),
            ("xl/_rels/workbook.xml.rels", r#"<Relationships><Relationship Id="rId7" Type="x" Target="worksheets/sheet1.xml"/></Relationships>"#),
            ("xl/worksheets/sheet1.xml", r#"<worksheet><cols><col min="1"/></cols><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="C1" t="s"><v>1</v></c></row><row r="2"><c r="A2"><v>12.5</v></c><c r="B2" t="b"><v>1</v></c><c r="C2" t="inlineStr"><is><t>متن</t></is></c></row></sheetData></worksheet>"#),
        ];
        assert_eq!(xlsx_text(&office(&parts)).unwrap(), "## فروش\nنام\t\tشهر من\n12.5\tTRUE\tمتن");
    }

    #[test]
    fn damaged_files_are_refused_without_a_panic() {
        assert!(docx_text(b"PK\x05\x06").is_err());
        assert!(docx_text(b"not a zip at all").is_err());
        let whole = office(&[("word/document.xml", "<w:p><w:t>a</w:t></w:p>")]);
        for cut in 0..whole.len() {
            let _ = docx_text(&whole[..cut]);
        }
    }

    #[test]
    fn columns() {
        assert_eq!(["A1", "Z3", "AA9", "7"].map(column), [Some(0), Some(25), Some(26), None]);
    }
}
