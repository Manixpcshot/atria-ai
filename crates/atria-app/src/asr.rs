//! Speech to text: the TinyASR model catalogue, the downloader, and the checks that
//! decide whether a downloaded file may be loaded at all.
//!
//! TinyASR is the int4 speech model Telegram open-sourced (`TelegramMessenger/TinyASR`
//! on Hugging Face) and the engine behind the Vox app. One download is one language
//! *group*: `en-fa` carries English and Persian together, `en-es-it-pt` carries
//! Portuguese, `en-ru-uk` carries the Cyrillic pairs. A person who dictates in two
//! languages fetches one file, not two.
//!
//! What this module promises, and why each part is here:
//!
//! * the **compressed** length and content hash of every pack are pinned below, taken
//!   from the repository's own LFS listing. A length alone catches a truncated
//!   download or a captive-portal page; a hash catches a file that arrived complete
//!   but is not the one this build was tested with.
//! * the **unpacked** length is *not* pinned, because the listing does not publish it.
//!   Inventing it would be a number that fails at random. Instead a verified install
//!   is recorded in `manifest.json` and only a recorded file counts as installed, so
//!   a hand-copied or half-written model is reported as missing rather than loaded.
//! * a rejected download removes its own partial files, so a failed attempt never
//!   fills the disk.
//!
//! Nothing here knows about microphones or Tauri: a folder, a url and a progress
//! closure. That is what makes every rule above testable without audio hardware.

use std::fs;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, Instant};

/// The official repository, at its default revision. Packs arrive gzipped.
pub const BASE: &str = "https://huggingface.co/TelegramMessenger/TinyASR/resolve/main/models/";

/// One thing the user can download: a language pack, or a core component.
#[derive(Clone, Copy)]
pub struct File {
    /// What the interface calls it.
    pub id: &'static str,
    /// Its name in the repository.
    pub remote: &'static str,
    /// The languages it recognises, as the model names them. Empty for a core file.
    pub langs: &'static [&'static str],
    /// Size of the download, as published by the repository.
    pub packed: u64,
    /// sha256 of the compressed file.
    pub sha256: &'static str,
}

/// A pack: `<id>.tzf.gz` in the repository, `<id>.tzf` on disk.
macro_rules! pack {
    ($id:literal, $langs:expr, $packed:expr, $sha:literal) => {
        File { id: $id, remote: concat!($id, ".tzf.gz"), langs: $langs, packed: $packed, sha256: $sha }
    };
}

/// The packs: the id, the languages, the published length and the published hash of
/// every LFS object, read from
/// `https://huggingface.co/api/models/TelegramMessenger/TinyASR/tree/main/models`.
/// When the host re-uploads a pack its hash changes, the download stops being
/// accepted, and this table is what needs refreshing — deliberately loudly.
pub const PACKS: &[File] = &[
    pack!("en-fa", &["en", "fa"], 30_111_631, "026ec5da9f9eede7619f2c18e1fe2766a389dd6368f998572d2edc7cb9e36411"),
    pack!("fa", &["fa"], 35_815_690, "88dce8f9af55e337f325834222808017fe5764a35e5a8ac52375b4779808e71f"),
    pack!("ar", &["ar"], 31_288_180, "ab77dcb6a17fd2b4b0d0ecf1534f6b1147ab28dbabcd6e5a4c4340bdd5eeb4e3"),
    pack!("en-es-it-pt", &["en", "es", "it", "pt"], 32_201_841, "7f2dcfcf16abd076769291aff538afa48ae08697c1ec69b90c7b9896f28b2e20"),
    pack!("en-ru-uk", &["en", "ru", "uk"], 33_400_935, "5215d4e6c90b9c119f1267862d83833ba5b6ea9c28c5df4ebefe4265e26f2f53"),
    pack!("en-km", &["en", "km"], 30_127_841, "3c967ecf85208ef859f8610084df306b844f01a82f072aeda1413f960774d590"),
    pack!("fr-de", &["fr", "de"], 32_274_593, "bad824503ae2250abab9004e36e863746e540209e01200a2294314e185a6b226"),
    pack!("nl-sv-no-da-is-af", &["nl", "sv", "no", "da", "is", "af"], 38_278_216, "f3953e13b986071c11fc333ae6d9ca973fc0a67e9364fb5203e4ac7082e8d234"),
    pack!("pl-cs-sk", &["pl", "cs", "sk"], 31_813_763, "66ecf9a7b787e9dc77e8b1eb56357e38f309101ea8c531825b34961f8da891fd"),
    pack!("bg-sr-hr-bs-sl-mk", &["bg", "sr", "hr", "bs", "sl", "mk"], 36_792_910, "5a0818f88129b4ca15a6e5684901329a056661d9b8b8025d69ac8bb242d9d189"),
    pack!("hi-mr-ur", &["hi", "mr", "ur"], 31_845_582, "e3e961db0dfb0fc7508b70015280a1e7aae97d5a458840ca08b7d475e59a94ed"),
    pack!("gu-bn-pa-si-or-as", &["gu", "bn", "pa", "si", "or", "as"], 38_290_793, "5199fb8981ed019731d7baa1b078043607814b9c10ee76f0ef741a4583d9c83d"),
    pack!("ta-te-kn-ml", &["ta", "te", "kn", "ml"], 38_749_394, "650a602c38c3472f0edc7aed79419fa059dc1b8887dc2e49e2333503add04853"),
    pack!("tr-az", &["tr", "az"], 31_313_496, "8c24de3262e4615cb0734a32be7ebf9e48eaddf60d9a9bfd4f95d16bb0691a78"),
    pack!("kk-ky", &["kk", "ky"], 37_766_858, "9af0bc3bb49824d7c5e02a9f81118b19d5d8984af75479a8ab18e8e0ccc7bd12"),
    pack!("tt-ba", &["tt", "ba"], 37_754_681, "3417ec872ce7cd9fff0935534a01d788d05b66d5c3e1b6c84f2b46d020442052"),
    pack!("hu-fi-et", &["hu", "fi", "et"], 37_774_766, "1a9748a89206e1dd0d34111d36e9c26e6ce81118da9258287601adcaaebca353"),
    pack!("lt-lv", &["lt", "lv"], 36_807_639, "908d833e27a77289c20ff114b9567e45836d33eb7b79af037df649906b7d6991"),
    pack!("ro-sq", &["ro", "sq"], 36_809_390, "3ded1e7a2330cf38ebabbf1521d90f91ab6f3c32fbf01be009910fc190546d91"),
    pack!("ka-hy", &["ka", "hy"], 36_813_389, "28977ea8f4dae34968e1bc8f717dc8c34773fdbad97e5991c4fa369e22e5d73b"),
    pack!("id-ms", &["id", "ms"], 31_307_736, "5f4dc3a9a59b4ffbac3dfcef3cbd487c1859cb3967f38c1400e7a85230ae7eac"),
    pack!("th-lo", &["th", "lo"], 36_804_870, "0293cfe94a3a344c308365e348570427d6436f7bcc737da961d69eedc4c2b7d8"),
    pack!("zh", &["zh"], 37_248_428, "533cd1ccf30fc6f4e0308dfa81f80f0323bacc51a927c1850a24e7a8e176bb59"),
    pack!("yue", &["yue"], 39_728_127, "8e7cce5aed5c546930259bb7f0eb5073b72194c2a403775b5b30e00c32fec29e"),
    pack!("ja", &["ja"], 38_764_152, "a45ae9ceefd835f445129186d305162ee40a2c7603b2c8bd762e4a51cbb303d7"),
    pack!("ko", &["ko"], 37_771_646, "90628502ceb88b0d06f7d47a0d01f2a2c5be7ff5df940050c8a58837396a24f0"),
    pack!("vi", &["vi"], 36_794_068, "57435cb0ccc03aabd571b15fe550dcb5474f7abc75d4e7f541aaa7d5cf6d25fe"),
    pack!("my", &["my"], 35_838_550, "d0deec7b8c745e5f66424c3b98e745d300b0c5f881372a040216dfcbdffda7ce"),
    pack!("am", &["am"], 36_730_123, "51a75b6df8bdc1b1d220015c5a9849499dfe63b8e1c59b7e9d4fa5777f6bb827"),
    pack!("bn", &["bn"], 35_834_382, "acf676cdf33b97072f83224a5af7af105f1a4d86d7e448b6a4afc5d387cba791"),
    pack!("el", &["el"], 35_845_004, "d3f8672c1908d2bcc34c92ee33b32ea89deea0c0e94559b923d5b4a7f3cc2361"),
    pack!("he", &["he"], 37_799_563, "dcda824d137c690816796803af6dfccaab82beb3a1d9387e446803b12aa2d365"),
    pack!("ku", &["ku"], 36_787_158, "142e1985f19571e75761fecd7d40d27d67f6c21090e4245cdebbb28205b08ae8"),
    pack!("mn", &["mn"], 36_715_471, "4ad0c074a4996f2e7de27a96504b5967fb53dc218b1c701c7c7b34d87f50f295"),
    pack!("tg", &["tg"], 36_742_394, "362f72d70df36b7c7dfeb78b440165d2c3035468dcb39eed0997aa371ebe2f69"),
    pack!("tk", &["tk"], 36_778_359, "17c8a03f92f6a80f3d20536fea81b685b8fe801f7b2226c767cf0f27fb27c967"),
    pack!("uz", &["uz"], 34_192_838, "28593eb4d94907077162a508c3953913e25ee1ae7e1c49888812e86e4a955546"),
    pack!("be", &["be"], 36_771_925, "550c75a2e67f7d9a8f9a294a30d174ea3d4e6823035ce7905581f034c406f744"),
];

/// The files every pack depends on, plus the two that make dictation pleasant.
pub const CORE: &[File] = &[
    // Voice activity detection. Required: without it a sentence never ends.
    File { id: "vad", remote: "silero_vad.onnx.gz", langs: &[], packed: 1_936_861, sha256: "4f4fd094f7d05a852d037c5c190c91fd2c0b87047f4f788da63ad7322e7fbc13" },
    // Punctuation and paragraph restoration over the finished answer. Optional.
    File { id: "para", remote: "tinypar.tpar.gz", langs: &[], packed: 714_826, sha256: "cc84c450dd4e4fd84932e09f1e4154cced22ce2026a2e949d26ceeca072a4d50" },
    // Language identification, for a multi-language pack with no language chosen.
    File { id: "lid", remote: "tinylid.bin.gz", langs: &[], packed: 3_877_996, sha256: "40237963d6012b31ac8a62a3efe887f0a1a1a07ed6dd99bf0b3e48b739029876" },
];

/// Where the models live: `~/.atria/models`, beside the chats.
pub fn dir_of(root: &Path) -> PathBuf {
    root.join("models")
}

pub fn all() -> Vec<&'static File> {
    let mut out: Vec<&'static File> = PACKS.iter().collect();
    out.extend(CORE.iter());
    out
}

pub fn find(id: &str) -> Option<&'static File> {
    all().into_iter().find(|f| f.id == id)
}

/// The name on disk: `<id>.tzf` for a pack, the remote name without `.gz` for a core
/// file. The recognizer reads a plain file, never a gzip stream.
pub fn stored(item: &File) -> String {
    if item.langs.is_empty() {
        item.remote.trim_end_matches(".gz").to_string()
    } else {
        format!("{}.tzf", item.id)
    }
}

pub fn url_of(item: &File) -> String {
    format!("{BASE}{}", item.remote)
}

fn manifest_path(dir: &Path) -> PathBuf {
    dir.join("manifest.json")
}

fn read_manifest(dir: &Path) -> serde_json::Value {
    fs::read_to_string(manifest_path(dir))
        .ok()
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or_else(|| serde_json::json!({}))
}

/// Remember a finished install: which content it came from and how long the file the
/// recognizer will read really is.
fn note_installed(dir: &Path, item: &File, unpacked: u64) {
    let mut manifest = read_manifest(dir);
    manifest[stored(item)] = serde_json::json!({ "id": item.id, "sha256": item.sha256, "bytes": unpacked });
    let text = serde_json::to_string_pretty(&manifest).unwrap_or_default();
    let _ = fs::write(manifest_path(dir), text);
}

/// Installed means: the file is there, it is the length this build unpacked, and this
/// build recorded having verified its content. Anything else is "not installed", with
/// the reason, because loading a hand-copied or truncated model produces confident
/// nonsense rather than an error.
pub fn state_of(dir: &Path, item: &File) -> (&'static str, u64) {
    let path = dir.join(stored(item));
    let Ok(meta) = fs::metadata(&path) else { return ("missing", 0) };
    if !meta.is_file() {
        return ("missing", 0);
    }
    let bytes = meta.len();
    match read_manifest(dir).get(stored(item)) {
        None => ("unverified", bytes),
        Some(entry) => {
            if entry.get("sha256").and_then(|v| v.as_str()) != Some(item.sha256) {
                ("stale", bytes)
            } else if entry.get("bytes").and_then(|v| v.as_u64()) != Some(bytes) {
                ("broken", bytes)
            } else {
                ("ready", bytes)
            }
        }
    }
}

/// One row for the interface.
pub fn row(dir: &Path, item: &File) -> serde_json::Value {
    let (state, bytes) = state_of(dir, item);
    serde_json::json!({
        "id": item.id,
        "langs": item.langs,
        "packed": item.packed,
        "bytes": bytes,
        "url": url_of(item),
        "core": item.langs.is_empty(),
        "state": state,
        "working": is_working(item.id),
    })
}

/// Everything the settings page shows at once: the packs, the core files, the folder
/// and how much room is left in it.
pub fn status(root: &Path, free: u64) -> serde_json::Value {
    let dir = dir_of(root);
    serde_json::json!({
        "dir": dir.to_string_lossy(),
        "free": free,
        // What one dictation costs: the voice detector plus the recommended English +
        // Persian pack. The paragraph model and the language identifier are wanted, not
        // needed, so they are not counted into the number shown before a download.
        "need": find("vad").map(|v| v.packed).unwrap_or(0) + find("en-fa").map(|p| p.packed).unwrap_or(0),
        "core": CORE.iter().map(|c| row(&dir, c)).collect::<Vec<_>>(),
        "packs": PACKS.iter().map(|p| row(&dir, p)).collect::<Vec<_>>(),
    })
}

// What is downloading, and what the user asked to stop. Two lists, because pressing
// cancel on one pack must not disturb another that is running.
static WORKING: Mutex<Vec<String>> = Mutex::new(Vec::new());
static CANCELLED: Mutex<Vec<String>> = Mutex::new(Vec::new());

fn list_flag(list: &Mutex<Vec<String>>, id: &str) -> bool {
    list.lock().map(|items| items.iter().any(|p| p == id)).unwrap_or(false)
}

fn list_add(list: &Mutex<Vec<String>>, id: &str) {
    if let Ok(mut items) = list.lock() {
        if !items.iter().any(|p| p == id) {
            items.push(id.to_string());
        }
    }
}

fn list_drop(list: &Mutex<Vec<String>>, id: &str) {
    if let Ok(mut items) = list.lock() {
        items.retain(|p| p != id);
    }
}

fn is_working(id: &str) -> bool {
    list_flag(&WORKING, id)
}

/// Ask a running download to stop. It answers with an error saying so and leaves no
/// partial file behind.
pub fn cancel(id: &str) -> bool {
    if !is_working(id) {
        return false;
    }
    list_add(&CANCELLED, id);
    true
}

/// Fetch `item` from the repository into `dir`.
pub fn fetch(item: &File, dir: &Path, progress: &mut dyn FnMut(u64, u64, &str)) -> Result<PathBuf, String> {
    fetch_from(&url_of(item), item, dir, progress)
}

/// The same, with the address supplied: the tests point this at a local server and the
/// app passes the repository url, so the checks below are the ones that ship.
pub fn fetch_from(url: &str, item: &File, dir: &Path, progress: &mut dyn FnMut(u64, u64, &str)) -> Result<PathBuf, String> {
    fs::create_dir_all(dir).map_err(|e| format!("the models folder could not be created: {e}"))?;
    list_add(&WORKING, item.id);
    list_drop(&CANCELLED, item.id);
    let out = fetch_inner(url, item, dir, progress);
    list_drop(&WORKING, item.id);
    list_drop(&CANCELLED, item.id);
    out
}

fn fetch_inner(url: &str, item: &File, dir: &Path, progress: &mut dyn FnMut(u64, u64, &str)) -> Result<PathBuf, String> {
    let part = dir.join(format!("{}.{}.part", stored(item), std::process::id()));
    let plain = dir.join(format!("{}.{}.unpacking", stored(item), std::process::id()));
    let final_path = dir.join(stored(item));
    let result = (|| -> Result<u64, String> {
        let client = reqwest::blocking::Client::builder()
            .user_agent(concat!("Atria/", env!("CARGO_PKG_VERSION")))
            .connect_timeout(Duration::from_secs(20))
            .timeout(Duration::from_secs(3600))
            .build()
            .map_err(|e| format!("the download could not start: {e}"))?;
        let mut response = client.get(url).send().map_err(|e| format!("the download could not start: {e}"))?;
        let code = response.status();
        if !code.is_success() {
            return Err(format!("the model host answered {code} for {}", item.remote));
        }
        let total = response.content_length().unwrap_or(item.packed);
        let mut hasher = ring::digest::Context::new(&ring::digest::SHA256);
        let mut out = fs::File::create(&part).map_err(|e| format!("the model could not be saved: {e}"))?;
        let mut chunk = vec![0u8; 128 * 1024];
        let mut got = 0u64;
        let mut last = Instant::now();
        loop {
            if list_flag(&CANCELLED, item.id) {
                return Err("the download was stopped".to_string());
            }
            let read = response.read(&mut chunk).map_err(|e| format!("the download stopped partway: {e}"))?;
            if read == 0 {
                break;
            }
            out.write_all(&chunk[..read]).map_err(|e| format!("the model could not be saved: {e}"))?;
            hasher.update(&chunk[..read]);
            got += read as u64;
            if last.elapsed() > Duration::from_millis(200) {
                progress(got, total, "download");
                last = Instant::now();
            }
        }
        out.flush().map_err(|e| format!("the model could not be saved: {e}"))?;
        drop(out);
        let hex: String = hasher.finish().as_ref().iter().map(|b| format!("{b:02x}")).collect();
        if hex != item.sha256 {
            return Err(format!(
                "{} arrived with content this build does not recognise, so it was not installed. It hashed to {hex}, and Atria was built expecting {}.",
                item.remote, item.sha256
            ));
        }
        progress(got, total.max(got), "unpack");
        let src = fs::File::open(&part).map_err(|e| format!("the model could not be read back: {e}"))?;
        let mut gz = flate2::read::GzDecoder::new(src);
        let mut sink = fs::File::create(&plain).map_err(|e| format!("the model could not be unpacked: {e}"))?;
        let mut buf = vec![0u8; 256 * 1024];
        let mut written = 0u64;
        loop {
            let read = gz.read(&mut buf).map_err(|e| format!("the model is not a readable archive: {e}"))?;
            if read == 0 {
                break;
            }
            sink.write_all(&buf[..read]).map_err(|e| format!("the model could not be unpacked: {e}"))?;
            written += read as u64;
        }
        sink.flush().map_err(|e| format!("the model could not be unpacked: {e}"))?;
        drop(sink);
        if written == 0 {
            return Err(format!("{} unpacked to nothing", item.remote));
        }
        // Put it in place only now that every check has passed.
        if fs::rename(&plain, &final_path).is_err() {
            fs::copy(&plain, &final_path).map_err(|e| format!("the model could not be put in place: {e}"))?;
        }
        Ok(written)
    })();
    let _ = fs::remove_file(&part);
    let _ = fs::remove_file(&plain);
    match result {
        Ok(written) => {
            note_installed(dir, item, written);
            progress(item.packed, item.packed, "done");
            Ok(final_path)
        }
        Err(error) => Err(error),
    }
}

/// Delete one installed file and forget its record. The manifest entry goes too, so a
/// later copy of the same name is reported as unverified rather than trusted.
pub fn remove(root: &Path, id: &str) -> Result<(), String> {
    let item = find(id).ok_or_else(|| "Atria does not know a model with that name".to_string())?;
    let dir = dir_of(root);
    let path = dir.join(stored(item));
    if path.exists() {
        fs::remove_file(&path).map_err(|e| format!("the model could not be removed: {e}"))?;
    }
    let mut manifest = read_manifest(&dir);
    if let Some(map) = manifest.as_object_mut() {
        map.remove(&stored(item));
    }
    let text = serde_json::to_string_pretty(&manifest).unwrap_or_default();
    fs::write(manifest_path(&dir), text).map_err(|e| format!("the model list could not be updated: {e}"))?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn gzip(body: &[u8]) -> Vec<u8> {
        use flate2::write::GzEncoder;
        use flate2::Compression;
        let mut gz = GzEncoder::new(Vec::new(), Compression::default());
        gz.write_all(body).unwrap();
        gz.finish().unwrap()
    }

    fn sha(bytes: &[u8]) -> String {
        ring::digest::digest(&ring::digest::SHA256, bytes).as_ref().iter().map(|b| format!("{b:02x}")).collect()
    }

    fn temp_dir(tag: &str) -> PathBuf {
        let nonce = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos();
        let dir = std::env::temp_dir().join(format!("atria-asr-{tag}-{}-{nonce}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    /// A catalogue entry with a digest the test controls: the code under test is the
    /// same `fetch_from` the app calls.
    /// A catalogue entry holds names the whole program lives as long as, and a test has a
    /// digest it just computed. Leaking the string is the honest way to square the two: a
    /// test process ends, and nothing reads these bytes after that.
    fn keep(text: String) -> &'static str {
        Box::leak(text.into_boxed_str())
    }

    fn probe(id: &'static str, digest: &'static str) -> File {
        File { id, remote: "fixture.gz", langs: &["en"], packed: 64, sha256: digest }
    }

    /// One connection, one response, no dependencies beyond std.
    fn serve(body: Vec<u8>) -> (String, std::sync::mpsc::Sender<()>) {
        use std::io::Write as _;
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = format!("http://{}/model.gz", listener.local_addr().unwrap());
        let (stop, stop_rx) = std::sync::mpsc::channel::<()>();
        std::thread::spawn(move || {
            for stream in listener.incoming() {
                if stop_rx.try_recv().is_ok() {
                    return;
                }
                let Ok(mut stream) = stream else { continue };
                let mut request = [0u8; 1024];
                let _ = stream.read(&mut request);
                let head = format!("HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", body.len());
                let _ = stream.write_all(head.as_bytes());
                let _ = stream.write_all(&body);
                let _ = stream.flush();
            }
        });
        (addr, stop)
    }

    #[test]
    fn every_entry_names_a_file_a_length_and_a_digest() {
        // This table is the only thing between a wrong byte and a model that
        // confidently transcribes nonsense, so no field may be left blank.
        let items = all();
        assert!(items.len() >= 38, "the pack list lost entries: {}", items.len());
        for item in items {
            assert!(!item.id.is_empty() && !item.remote.is_empty(), "{}: empty name", item.id);
            assert!(item.remote.ends_with(".gz"), "{}: the repository serves gzip packs", item.id);
            assert!(item.sha256.len() == 64 && item.sha256.bytes().all(|b| b.is_ascii_hexdigit()), "{}: digest is not 64 hex digits", item.id);
            assert_eq!(item.sha256, item.sha256.to_lowercase(), "{}: digest must be lower case", item.id);
            assert!(item.packed > 500_000, "{}: {} bytes is not a model", item.id, item.packed);
            let url = url_of(item);
            assert!(url.starts_with(BASE), "{}: wrong host", item.id);
            assert_eq!(url.matches("://").count(), 1, "{}: not one address: {url}", item.id);
            assert!(url.ends_with(item.remote), "{}: url does not name the file", item.id);
            if !item.langs.is_empty() {
                assert_eq!(item.remote, format!("{}.tzf.gz", item.id), "{}: pack name does not follow the rule", item.id);
                assert_eq!(stored(item), format!("{}.tzf", item.id));
            } else {
                assert_eq!(stored(item), item.remote.trim_end_matches(".gz"), "{}: core name keeps .gz", item.id);
            }
        }
        let mut ids: Vec<&str> = all().iter().map(|f| f.id).collect();
        let before = ids.len();
        ids.sort_unstable();
        ids.dedup();
        assert_eq!(before, ids.len(), "two entries share an id");
        // Languages are deliberately shared between packs — English sits in most of them,
        // and `fa` is both alone and paired with English — so what has to hold is that an
        // entry never lists one language twice, and that the shelf really covers the
        // languages this feature was built for.
        for item in all() {
            let mut own: Vec<&str> = item.langs.iter().copied().collect();
            let before = own.len();
            own.sort_unstable();
            own.dedup();
            assert_eq!(before, own.len(), "{}: the same language is listed twice", item.id);
        }
        let mut tongue: Vec<&str> = all().iter().flat_map(|f| f.langs.iter().copied()).collect();
        tongue.sort_unstable();
        tongue.dedup();
        assert!(tongue.len() >= 40, "the shelf lost languages: {}", tongue.len());
        assert!(tongue.contains(&"fa") && tongue.contains(&"pt") && tongue.contains(&"en"), "the languages of this feature are not on the shelf");
    }

    #[test]
    fn the_languages_this_feature_exists_for_are_reachable() {
        for (lang, name) in [("fa", "Persian"), ("pt", "Portuguese"), ("ru", "Russian"), ("uk", "Ukrainian"), ("kk", "Kazakh"), ("uz", "Uzbek"), ("ar", "Arabic"), ("en", "English"), ("zh", "Chinese")] {
            assert!(PACKS.iter().any(|p| p.langs.contains(&lang)), "no pack recognises {name} ({lang})");
        }
        assert!(find("en-fa").is_some(), "the recommended English + Persian pack is gone");
        assert!(find("vad").is_some(), "without the voice detector a sentence never ends");
    }

    #[test]
    fn a_good_download_is_hashed_unpacked_and_recorded() {
        let body = b"the whole model, uncompressed, in plain bytes.".to_vec();
        let gz = gzip(&body);
        let (url, _keep) = serve(gz.clone());
        let dir = temp_dir("good");
        let item = probe("good", keep(sha(&gz)));
        let mut phases: Vec<String> = Vec::new();
        let out = fetch_from(&url, &item, &dir, &mut |_, _, phase| phases.push(phase.to_string()));
        assert!(out.is_ok(), "a good download failed: {:?}", out);
        assert_eq!(fs::read(dir.join("good.tzf")).unwrap(), body, "the file on disk is not the model");
        assert!(phases.contains(&"unpack".to_string()) && phases.last().map(|p| p.as_str()) == Some("done"), "phases: {phases:?}");
        assert_eq!(state_of(&dir, &item).0, "ready", "a verified install is not reported as ready");
        assert_eq!(fs::read_dir(&dir).unwrap().count(), 2, "a partial file was left behind: {:?}", fs::read_dir(&dir).unwrap().map(|e| e.unwrap().file_name()).collect::<Vec<_>>());
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn content_that_does_not_match_the_digest_is_never_installed() {
        let body = b"someone else's bytes entirely".to_vec();
        let (url, _keep) = serve(gzip(&body));
        let dir = temp_dir("digest");
        let item = probe("bad", keep(sha(b"some other content").to_string()));
        let error = fetch_from(&url, &item, &dir, &mut |_, _, _| {}).expect_err("a wrong digest must not install");
        assert!(error.contains("does not recognise"), "unhelpful error: {error}");
        assert!(error.contains("It hashed to") && error.contains("expecting"), "the error must show both digests: {error}");
        assert_eq!(fs::read_dir(&dir).unwrap().count(), 0, "a rejected download left a file behind");
        assert_eq!(state_of(&dir, &item).0, "missing");
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn an_empty_unpack_is_refused_and_a_stale_file_says_stale() {
        // gzip of nothing: the hash of the archive is fine, the model inside is not.
        let empty = gzip(b"");
        let (url, _keep) = serve(empty.clone());
        let dir = temp_dir("empty");
        let item = probe("zero", keep(sha(&empty)));
        let error = fetch_from(&url, &item, &dir, &mut |_, _, _| {}).expect_err("an empty model must not install");
        assert!(error.contains("unpacked to nothing"), "unhelpful error: {error}");
        assert_eq!(fs::read_dir(&dir).unwrap().count(), 0, "the partial unpack survived");
        fs::remove_dir_all(&dir).ok();

        // A file that appeared by hand, with no record: not trusted.
        let dir = temp_dir("stale");
        fs::write(dir.join("en-fa.tzf"), "copied by hand").unwrap();
        let pack = find("en-fa").unwrap();
        assert_eq!(state_of(&dir, pack).0, "unverified", "a hand-copied pack must not be trusted");
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn a_pack_built_for_another_digest_reports_stale_after_a_record() {
        let dir = temp_dir("moved");
        fs::write(manifest_path(&dir), r#"{"en-fa.tzf":{"id":"en-fa","sha256":"0000000000000000000000000000000000000000000000000000000000000000","bytes":42}}"#).unwrap();
        fs::write(dir.join("en-fa.tzf"), vec![7u8; 42]).unwrap();
        let pack = find("en-fa").unwrap();
        assert_eq!(state_of(&dir, pack).0, "stale", "a pack from another build must say stale");
        // The same file, but the record says it is shorter than it is now.
        fs::write(manifest_path(&dir), format!(r#"{{"en-fa.tzf":{{"id":"en-fa","sha256":"{}","bytes":7}}}}"#, pack.sha256)).unwrap();
        assert_eq!(state_of(&dir, pack).0, "broken", "a pack that changed length must say broken");
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn removing_a_model_forgets_its_record_too() {
        // Its own root: tests run in parallel and share the temporary directory.
        let nonce = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos();
        let root = std::env::temp_dir().join(format!("atria-asr-root-{}-{nonce}", std::process::id()));
        let dir = dir_of(&root);
        let pack = find("fa").unwrap();
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join(stored(pack)), "bytes").unwrap();
        note_installed(&dir, pack, 5);
        assert_eq!(state_of(&dir, pack).0, "ready");
        remove(&root, "fa").unwrap();
        assert!(!dir.join(stored(pack)).exists());
        assert_eq!(state_of(&dir, pack).0, "missing");
        fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn cancel_targets_only_the_pack_that_is_running() {
        list_add(&WORKING, "en-fa");
        assert!(!cancel("fa"), "a pack that is not downloading cannot be cancelled");
        assert!(cancel("en-fa"));
        assert!(list_flag(&CANCELLED, "en-fa"));
        assert!(!list_flag(&CANCELLED, "fa"));
        list_drop(&WORKING, "en-fa");
        list_drop(&CANCELLED, "en-fa");
        assert!(!is_working("en-fa"));
    }

    #[test]
    fn the_status_page_reports_sizes_and_states_without_reading_the_models() {
        let dir = temp_dir("status");
        let free = 500_000_000_000;
        let view = status(&dir, free);
        assert_eq!(view["free"].as_u64(), Some(free));
        assert_eq!(view["packs"].as_array().unwrap().len(), PACKS.len());
        assert_eq!(view["core"].as_array().unwrap().len(), CORE.len());
        let first = &view["packs"][0];
        assert_eq!(first["state"].as_str(), Some("missing"), "an empty folder must report nothing installed");
        assert!(first["packed"].as_u64().unwrap() > 30_000_000);
        assert!(first["url"].as_str().unwrap().starts_with(BASE));
        // The suggested first download: the core detector plus one English + Persian pack.
        assert_eq!(view["need"].as_u64(), Some(1_936_861 + 30_111_631));
        fs::remove_dir_all(&dir).ok();
    }
}

// ---------------------------------------------------------------------------
// What the interface calls
// ---------------------------------------------------------------------------

use tauri::{AppHandle, Emitter};

/// One download event: `phase` is download / unpack / done, and an error means the
/// attempt is over and nothing was installed.
#[derive(Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct Progress {
    id: String,
    downloaded: u64,
    total: u64,
    phase: String,
    error: Option<String>,
}

fn report(app: &AppHandle, id: &str, downloaded: u64, total: u64, phase: &str, error: Option<String>) {
    let _ = app.emit(
        "atria:asr",
        Progress { id: id.to_string(), downloaded, total, phase: phase.to_string(), error },
    );
}

/// Free bytes where the models would go, or 0 when the question cannot be answered.
/// The number is asked of the folder the models live in, not of the user folder: a
/// machine with a small system disk and a big data disk has to see the disk that matters.
pub fn free_bytes(dir: &Path) -> u64 {
    let probe = if dir.exists() { dir.to_path_buf() } else { dir.parent().map(Path::to_path_buf).unwrap_or_else(|| dir.to_path_buf()) };
    free_at(&probe)
}

#[cfg(windows)]
fn free_at(path: &Path) -> u64 {
    use std::os::windows::ffi::OsStrExt;
    #[link(name = "kernel32")]
    extern "system" {
        fn GetDiskFreeSpaceExW(folder: *const u16, usable: *mut u64, total: *mut u64, free: *mut u64) -> i32;
    }
    let wide: Vec<u16> = path.as_os_str().encode_wide().chain(std::iter::once(0)).collect();
    let (mut usable, mut total, mut free) = (0u64, 0u64, 0u64);
    // SAFETY: the name is null terminated and the three outputs are plain locals.
    unsafe {
        if GetDiskFreeSpaceExW(wide.as_ptr(), &mut usable, &mut total, &mut free) == 0 {
            return 0;
        }
    }
    // The page asks for one number. The other two are read only to say what the call
    // answered: free is the raw free bytes, usable is what this user may write, and on a
    // folder with quotas the two differ — usable is the honest one for a download.
    let _ = (total, free);
    usable
}

#[cfg(not(windows))]
fn free_at(path: &Path) -> u64 {
    let target = path.to_string_lossy().to_string();
    let text = std::process::Command::new("df")
        .args(["-kP", &target])
        .output()
        .ok()
        .filter(|done| done.status.success())
        .map(|done| String::from_utf8_lossy(&done.stdout).to_string());
    // One line per filesystem: blocks of 1024 bytes, the third number is what is free.
    let free = text.as_deref().and_then(|t| t.lines().nth(1)).and_then(|line| line.split_whitespace().nth(3)).and_then(|n| n.parse::<u64>().ok());
    free.map(|kb| kb * 1024).unwrap_or(0)
}

/// Everything the settings page needs in one call.
#[tauri::command]
pub fn asr_status() -> Result<serde_json::Value, String> {
    let root = crate::commands::atria_root();
    let dir = dir_of(&root);
    Ok(status(&root, free_bytes(&dir)))
}

/// Fetch one pack or core file in the background and report progress as it goes.
/// The call answers as soon as the transfer has been handed over: the result of the
/// download arrives on `atria:asr`.
#[tauri::command]
pub fn asr_download(app: AppHandle, id: String) -> Result<serde_json::Value, String> {
    let item = find(id.trim()).ok_or_else(|| "Atria does not know a model with that name".to_string())?;
    if is_working(item.id) {
        return Err("that model is already being downloaded".to_string());
    }
    let root = crate::commands::atria_root();
    let dir = dir_of(&root);
    let free = free_bytes(&dir);
    // Ask before a transfer that cannot finish: the packed file, plus room for the
    // unpacked one, which is roughly four times bigger.
    if free > 0 && free < item.packed * 5 {
        return Err(format!(
            "only {} MB free in {}; a pack of {} MB needs room for the download and the model inside it",
            free / 1_048_576,
            dir.to_string_lossy(),
            item.packed / 1_048_576
        ));
    }
    let id = item.id.to_string();
    // The thread needs a name of its own to report progress with, and the command answers
    // with the same id — one value cannot be moved into both.
    let for_thread = id.clone();
    let owned = item;
    std::thread::Builder::new()
        .name(format!("atria-asr-{id}"))
        .spawn(move || {
            let app_for_thread = app;
            let result = fetch(&owned, &dir, &mut |got, total, phase| {
                let app = app_for_thread.clone();
                report(&app, &for_thread, got, total, phase, None);
            });
            if let Err(error) = result {
                let app = app_for_thread.clone();
                report(&app, &for_thread, 0, 0, "error", Some(error));
            }
        })
        .map_err(|e| format!("the download could not start: {e}"))?;
    Ok(serde_json::json!({ "started": true, "id": id }))
}

/// Stop a running download.
#[tauri::command]
pub fn asr_cancel(id: String) -> Result<bool, String> {
    Ok(cancel(id.trim()))
}

/// Remove one installed model and forget its record.
#[tauri::command]
pub fn asr_remove(id: String) -> Result<(), String> {
    remove(&crate::commands::atria_root(), id.trim())
}
