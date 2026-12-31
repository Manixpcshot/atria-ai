//! The microphone and the recognizer.
//!
//! Two threads, and each one owns exactly what it must not share:
//!
//! * a **capture** thread. A `cpal` stream borrows its device and is not safe to move,
//!   so it is built, played and dropped on one thread; the webview only ever reads
//!   counters (`level`, `samples`) and a flag, so no UI call can block the audio callback.
//! * the **engine** thread, which is the only place `tinyasr::Models` exists. Loading a
//!   30 MB int4 pack takes seconds, so it is loaded once and kept; a finished recording
//!   is a message, and the answer comes back on `atria:voice`, so a long dictation never
//!   blocks a command.
//!
//! The model reads 16 kHz mono. A real microphone delivers 44.1 or 48 kHz in one or two
//! channels, so downmixing and resampling are not optional — and they are the parts that
//! can be quietly wrong, which is why `Resampler` is a plain struct the tests can drive
//! with numbers instead of a recording.

use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use std::path::Path;
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, AtomicU8, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

/// What the recognizer expects.
pub const RATE: u32 = 16_000;
/// Past five minutes the capture stops on its own: a buffer this long is already a
/// long message, and holding on to more is a leak with a timer attached.
pub const LIMIT_SECONDS: u64 = 300;
/// A recording shorter than this is a mis-click, not a dictation.
pub const SHORTEST_SECONDS: f32 = 0.4;

/// Mix device frames to mono and change the rate in one pass.
///
/// Output sample `k` reads input position `k * from_rate / RATE`. Both halves are kept as
/// integers — `want` counts the outputs produced so far and `base` the input frames fed so
/// far — so the position is exact rather than an accumulated float. Two things follow from
/// that, and both matter here: a forty-minute recording does not drift by a sample, and a
/// stream delivered in pieces of 106 samples gives the same numbers as one delivered whole.
/// An output whose *upper* neighbour has not arrived yet is left for the next callback; a
/// seam here is a click in the audio and a wrong word in the transcript.
#[derive(Debug)]
pub struct Resampler {
    from: u32,
    want: u64,
    base: u64,
    prev: f32,
    out: Vec<f32>,
}

impl Resampler {
    pub fn new(from_rate: u32) -> Self {
        // A device already at the target rate is copied, not interpolated.
        Self { from: from_rate.max(1), want: 0, base: 0, prev: 0.0, out: Vec::new() }
    }

    /// `frames` is interleaved: `channels` samples per frame.
    pub fn push(&mut self, frames: &[f32], channels: u16) {
        let lanes = usize::from(channels.max(1));
        let count = frames.len() / lanes;
        if count == 0 {
            return;
        }
        let mut mono = vec![0.0f32; count];
        if lanes > 1 {
            for (at, frame) in frames.chunks(lanes).take(count).enumerate() {
                let sum: f32 = frame.iter().copied().sum();
                mono[at] = sum / lanes as f32;
            }
        } else {
            mono.copy_from_slice(&frames[..count]);
        }
        // `prev` is the input sample that sits just before this chunk; the sample that
        // ends this chunk only becomes `prev` for the next one.
        let hold = self.prev;
        let last = mono[count - 1];
        if self.from == RATE {
            // No interpolation to do, so nothing to defer either: every frame is an
            // output sample. This is the path a 16 kHz device takes.
            self.out.extend_from_slice(&mono);
            self.base += count as u64;
            self.want = self.base;
            self.prev = last;
            return;
        }
        let from = u64::from(self.from);
        let rate = u64::from(RATE);
        // The last position whose upper neighbour exists in this chunk.
        let edge = (self.base + count as u64 - 1) * rate;
        while self.want * from < edge {
            let num = self.want * from;
            let at = num / rate;
            // One output can straddle a callback: its lower sample was the last one fed
            // before this chunk, and that is what `prev` carries.
            let a = match at.checked_sub(self.base) {
                Some(d) => mono[d as usize],
                None => hold,
            };
            // `at` is never more than one behind `base` — the loop stops at the first
            // output whose upper neighbour is missing — but the arithmetic is checked
            // anyway: a panic inside the audio callback would take the program with it.
            let b = match (at + 1).checked_sub(self.base) {
                Some(d) => mono.get(d as usize).copied().unwrap_or(a),
                None => a,
            };
            let frac = (num % rate) as f32 / rate as f32;
            self.out.push(a + (b - a) * frac);
            self.want += 1;
        }
        self.base += count as u64;
        self.prev = last;
    }

    /// Everything converted so far, leaving the buffer empty for the next callback.
    pub fn take(&mut self) -> Vec<f32> {
        std::mem::take(&mut self.out)
    }

    pub fn len(&self) -> usize {
        self.out.len()
    }

    pub fn is_empty(&self) -> bool {
        self.out.is_empty()
    }

    /// Seconds of model audio held so far.
    pub fn seconds(&self) -> f64 {
        seconds(self.out.len())
    }
}

/// Loudest sample of a chunk, in absolute value. A driver that hands over NaN is ignored
/// rather than freezing the meter at a nonsense value.
pub fn peak_of(frames: &[f32]) -> f32 {
    let mut top = 0.0f32;
    for value in frames {
        let now = value.abs();
        if now.is_finite() && now > top {
            top = now;
        }
    }
    top
}

/// The meter falls instead of flickering: a chunk of silence after a loud one still
/// shows most of the level, and reaches zero in well under a second.
pub fn level(previous: f32, peak: f32) -> f32 {
    let peak = if peak.is_finite() { peak.clamp(0.0, 1.0) } else { 0.0 };
    let held = previous.clamp(0.0, 1.0) * 0.80;
    if peak > held { peak } else { held }
}

/// Seconds of audio a buffer of model samples holds.
pub fn seconds(samples: usize) -> f64 {
    samples as f64 / f64::from(RATE)
}

/// A 16 kHz mono 16-bit PCM file: the shape the model reads, and the shape a saved
/// recording needs. The tests build their recognizer input with this, so the bytes
/// checked here are the bytes `tinyasr` is handed.
pub fn wav_mono(samples: &[f32], rate: u32) -> Vec<u8> {
    let mut pcm = Vec::with_capacity(samples.len() * 2);
    for value in samples {
        // 32768 rather than 32767: the cast saturates, so silence and full scale both
        // land on a sample the model can read, and -1.0 keeps its own value.
        let frame = (value.clamp(-1.0, 1.0) * 32768.0).round() as i16;
        pcm.extend_from_slice(&frame.to_le_bytes());
    }
    let data_len = pcm.len() as u32;
    let mut out = Vec::with_capacity(44 + pcm.len());
    out.extend_from_slice(b"RIFF");
    out.extend_from_slice(&(36 + data_len).to_le_bytes());
    out.extend_from_slice(b"WAVEfmt ");
    out.extend_from_slice(&16u32.to_le_bytes());
    out.extend_from_slice(&1u16.to_le_bytes()); // PCM
    out.extend_from_slice(&1u16.to_le_bytes()); // mono
    out.extend_from_slice(&rate.to_le_bytes());
    out.extend_from_slice(&(rate * 2).to_le_bytes());
    out.extend_from_slice(&2u16.to_le_bytes());
    out.extend_from_slice(&16u16.to_le_bytes());
    out.extend_from_slice(b"data");
    out.extend_from_slice(&data_len.to_le_bytes());
    out.extend_from_slice(&pcm);
    out
}

/// Which capture device to use. A saved name is a preference, not a fact: a headset
/// unplugged since yesterday must fall back to the system default instead of leaving a
/// button that does nothing. The boolean says whether that fallback was taken.
pub fn choose_device<'a>(names: &'a [String], stored: &str, default: Option<usize>) -> Option<(&'a str, bool)> {
    let stored = stored.trim();
    if !stored.is_empty() {
        if let Some(at) = names.iter().position(|name| name == stored) {
            return Some((names[at].as_str(), false));
        }
    }
    default.filter(|at| names.get(*at).is_some()).map(|at| (names[at].as_str(), true))
}

/// The words, written the way the model meant them. `join` is the model's own flag:
/// Khmer syllables and Chinese characters come out of it wanting no space, a paragraph
/// break arrives as a word whose whole text is a newline.
pub fn join_pieces(pieces: &[Vec<tinyasr::Word>]) -> String {
    let mut out = String::new();
    append_pieces(&mut out, pieces);
    out.trim().to_string()
}

fn append_pieces(out: &mut String, pieces: &[Vec<tinyasr::Word>]) {
    for piece in pieces {
        append_piece(out, piece);
    }
}

fn append_piece(out: &mut String, piece: &[tinyasr::Word]) {
    for word in piece {
        let text = word.text.trim_start();
        if text.is_empty() {
            // A word that is only whitespace is the model's own paragraph break. Keep the
            // line ends and throw away the spaces: two newlines make one blank line, and
            // an empty piece must not start the text with a break.
            let want = word.text.matches('\n').count().min(2);
            let have = out.chars().rev().take_while(|c| *c == '\n').count();
            for _ in have..want {
                out.push('\n');
            }
            continue;
        }
        if word.text.starts_with('\n') && !out.is_empty() && !out.ends_with('\n') {
            out.push('\n');
        }
        let space = !word.join && !out.is_empty() && !out.ends_with(' ') && !out.ends_with('\n');
        if space {
            out.push(' ');
        }
        out.push_str(text);
    }
}

/// The language to recognize in. TinyASR reads exactly one per pass and says so when
/// handed a list, so a name that the installed pack does not carry falls back to that
/// pack's first language rather than failing mid-recording.
pub fn pick_lang(wanted: &str, langs: &[&str]) -> Option<String> {
    let wanted = wanted.trim().to_lowercase();
    langs.iter().find(|have| have.to_lowercase() == wanted).copied().map(str::to_string).or_else(|| langs.first().map(|first| first.to_string()))
}

/// Which pack to dictate with: an installed one, or the first installed pack.
pub fn pick_pack(asked: &str, installed: &[String]) -> Option<String> {
    let asked = asked.trim();
    if !asked.is_empty() && installed.iter().any(|have| have == asked) {
        return Some(asked.to_string());
    }
    if asked.is_empty() {
        return installed.first().cloned();
    }
    None
}

// ---------------------------------------------------------------------------
// capture
// ---------------------------------------------------------------------------

/// What the audio callback and the window share. Everything the callback writes is an
/// atomic or a short-lived lock; nothing in it can wait on a person.
struct Sink {
    channels: u16,
    mix: Mutex<Resampler>,
    pcm: Mutex<Vec<f32>>,
    level: AtomicU32,
    samples: AtomicU64,
    stop: AtomicBool,
    failed: AtomicBool,
}

impl Sink {
    /// Called on the audio thread.
    fn deliver(&self, frames: &[f32]) {
        let top = peak_of(frames);
        let previous = f32::from_bits(self.level.load(Ordering::Relaxed));
        self.level.store(level(previous, top).to_bits(), Ordering::Relaxed);
        let Ok(mut mix) = self.mix.lock() else { return };
        mix.push(frames, self.channels);
        let chunk = mix.take();
        drop(mix);
        if chunk.is_empty() {
            return;
        }
        self.samples.fetch_add(chunk.len() as u64, Ordering::Relaxed);
        let Ok(mut buffer) = self.pcm.lock() else { return };
        buffer.extend_from_slice(&chunk);
        if buffer.len() as u64 > u64::from(RATE) * LIMIT_SECONDS {
            self.stop.store(true, Ordering::Relaxed);
        }
    }

    fn collected(&self) -> u64 {
        self.samples.load(Ordering::Relaxed)
    }
}

struct Live {
    sink: Arc<Sink>,
    started: Instant,
    device: String,
    rate: u32,
    channels: u16,
    handle: Option<std::thread::JoinHandle<()>>,
}

/// One recording at a time: a second microphone stream on the same device fails in ways
/// the user would only ever see as an empty transcript.
static LIVE: Mutex<Option<Live>> = Mutex::new(None);

/// Joining forever is not acceptable on a button press, and dropping the handle leaks a
/// thread that keeps writing to the device. So a watchdog asks the stream to stop, and
/// the join that follows can only take as long as one callback.
fn finish(live: &mut Live) {
    live.sink.stop.store(true, Ordering::Relaxed);
    let Some(handle) = live.handle.take() else { return };
    // A join that never returns would freeze the button and the device with it, so the
    // wait is bounded. The watchdog keeps poking the stop flag until this thread says it
    // is done, because a driver that is stuck in a callback only notices between frames.
    let watch = Arc::clone(&live.sink);
    let poking = Arc::new(AtomicBool::new(true));
    let until = Arc::clone(&poking);
    std::thread::spawn(move || {
        let give_up = Instant::now() + Duration::from_secs(5);
        while until.load(Ordering::Relaxed) && Instant::now() < give_up {
            watch.stop.store(true, Ordering::Relaxed);
            std::thread::sleep(Duration::from_millis(10));
        }
    });
    let deadline = Instant::now() + Duration::from_millis(1500);
    while !handle.is_finished() && Instant::now() < deadline {
        std::thread::sleep(Duration::from_millis(10));
    }
    poking.store(false, Ordering::Relaxed);
    if handle.is_finished() {
        // The stream is dropped by that thread as it returns, which is what releases the
        // microphone. Past the deadline the thread is left to finish on its own: the flag
        // is set, so it ends as soon as the driver answers, and holding the button
        // hostage to a driver that never answers is the worse failure.
        let _ = handle.join();
    }
}

fn complain(sink: Arc<Sink>) -> impl FnMut(cpal::StreamError) + Send + 'static {
    move |error| {
        eprintln!("microphone stream: {error:?}");
        sink.failed.store(true, Ordering::Relaxed);
        sink.stop.store(true, Ordering::Relaxed);
    }
}

/// Build a capture stream for one sample type: convert to f32, hand it to the sink.
fn record<T>(device: &cpal::Device, config: &cpal::StreamConfig, sink: &Arc<Sink>, map: fn(T) -> f32) -> Result<cpal::Stream, cpal::BuildStreamError>
where
    T: cpal::SizedSample + Copy + Send + 'static,
{
    let feed = Arc::clone(sink);
    let errors = complain(Arc::clone(sink));
    let mut scratch: Vec<f32> = Vec::new();
    device.build_input_stream(
        config,
        move |data: &[T], _info: &cpal::InputCallbackInfo| {
            scratch.clear();
            scratch.extend(data.iter().copied().map(map));
            feed.deliver(&scratch);
        },
        errors,
        None,
    )
}

/// Open the microphone by name, or the system default when that name is gone.
fn open(name: &str) -> Result<(cpal::Device, String, bool), String> {
    let host = cpal::default_host();
    let mut names: Vec<String> = Vec::new();
    let mut devices: Vec<cpal::Device> = Vec::new();
    if let Ok(list) = host.input_devices() {
        for device in list {
            let Ok(label) = device.name() else { continue };
            names.push(label);
            devices.push(device);
        }
    }
    if names.is_empty() {
        return Err("no microphone was found on this computer".to_string());
    }
    let default = host.default_input_device().and_then(|device| device.name().ok());
    let fallback = default.as_ref().and_then(|want| names.iter().position(|have| have == want));
    let Some((chosen, fell_back)) = choose_device(&names, name, fallback) else {
        return Err("no microphone is available: the system default is not one that can record".to_string());
    };
    let at = names.iter().position(|have| have == chosen).ok_or_else(|| "the microphone list changed while opening".to_string())?;
    let device = devices.swap_remove(at);
    Ok((device, chosen.to_string(), fell_back))
}

/// A device list for the settings page, with what each one would actually be opened at.
#[tauri::command]
pub fn voice_devices() -> Result<serde_json::Value, String> {
    let host = cpal::default_host();
    let default = host.default_input_device().and_then(|device| device.name().ok());
    let mut out = Vec::new();
    if let Ok(list) = host.input_devices() {
        for device in list {
            let Ok(name) = device.name() else { continue };
            let config = device.default_input_config().ok();
            out.push(serde_json::json!({
                "name": name,
                "rate": config.as_ref().map(|c| c.sample_rate().0).unwrap_or(0),
                "channels": config.as_ref().map(|c| c.channels()).unwrap_or(0),
                "format": config.as_ref().map(|c| format!("{:?}", c.sample_format())).unwrap_or_default(),
                "default": default.as_deref() == Some(name.as_str()),
            }));
        }
    }
    Ok(serde_json::json!({ "devices": out, "default": default }))
}

/// Start recording. The answer is immediate; `voice_state` is what the button reads,
/// and `voice_stop` is what turns the audio into words.
#[tauri::command]
pub fn voice_start(device: String) -> Result<serde_json::Value, String> {
    // The lock is only held for the question "is something already recording". Opening a
    // microphone can take a moment, and `voice_state` reads the same slot on every tick:
    // holding it here would freeze the timer at zero.
    if LIVE.lock().map(|slot| slot.is_some()).map_err(|_| "the recorder is busy")? {
        return Err("a recording is already running".to_string());
    }
    let (chosen, name, fell_back) = open(&device)?;
    let config = chosen.default_input_config().map_err(|e| format!("the microphone could not be configured: {e:?}"))?;
    let channels = config.channels().max(1);
    let rate = config.sample_rate().0;
    let format = config.sample_format();
    let stream_config: cpal::StreamConfig = config.into();
    let sink = Arc::new(Sink {
        channels,
        mix: Mutex::new(Resampler::new(rate)),
        pcm: Mutex::new(Vec::new()),
        level: AtomicU32::new(0),
        samples: AtomicU64::new(0),
        stop: AtomicBool::new(false),
        failed: AtomicBool::new(false),
    });
    let ready = Arc::new(AtomicU8::new(0));
    let thread_sink = Arc::clone(&sink);
    let thread_ready = Arc::clone(&ready);
    let handle = std::thread::Builder::new()
        .name("atria-voice".into())
        .spawn(move || {
            // Built here, dropped here: a cpal stream borrows the device it came from.
            let built = match format {
                cpal::SampleFormat::F32 => record(&chosen, &stream_config, &thread_sink, |v: f32| v),
                cpal::SampleFormat::I16 => record(&chosen, &stream_config, &thread_sink, |v: i16| f32::from(v) / 32768.0),
                cpal::SampleFormat::I32 => record(&chosen, &stream_config, &thread_sink, |v: i32| v as f32 / 2_147_483_648.0),
                cpal::SampleFormat::I8 => record(&chosen, &stream_config, &thread_sink, |v: i8| f32::from(v) / 128.0),
                cpal::SampleFormat::U8 => record(&chosen, &stream_config, &thread_sink, |v: u8| (f32::from(v) - 128.0) / 128.0),
                other => {
                    eprintln!("unsupported microphone sample format: {other:?}");
                    thread_sink.failed.store(true, Ordering::Relaxed);
                    thread_ready.store(2, Ordering::SeqCst);
                    return;
                }
            };
            match built {
                Ok(stream) => {
                    if stream.play().is_err() {
                        thread_sink.failed.store(true, Ordering::Relaxed);
                        thread_ready.store(2, Ordering::SeqCst);
                        return;
                    }
                    thread_ready.store(1, Ordering::SeqCst);
                    while !thread_sink.stop.load(Ordering::Relaxed) {
                        std::thread::sleep(Duration::from_millis(20));
                    }
                    drop(stream);
                }
                Err(error) => {
                    eprintln!("the microphone could not be opened: {error:?}");
                    thread_sink.failed.store(true, Ordering::Relaxed);
                    thread_ready.store(2, Ordering::SeqCst);
                }
            }
        })
        .map_err(|e| format!("the recorder could not start: {e}"))?;

    // Wait for the microphone to actually open: a denied permission or a busy device must
    // answer now, not as an empty transcript three seconds from now.
    let until = Instant::now() + Duration::from_millis(2000);
    while ready.load(Ordering::SeqCst) == 0 && Instant::now() < until {
        std::thread::sleep(Duration::from_millis(10));
    }
    match ready.load(Ordering::SeqCst) {
        1 => {}
        2 => {
            let _ = handle.join();
            return Err("the microphone refused to open. Another program may be holding it, or access is switched off in the system settings.".to_string());
        }
        _ => {
            sink.stop.store(true, Ordering::Relaxed);
            let _ = handle.join();
            return Err("the microphone took too long to answer and was released. Try again, or pick another device in Settings → Voice.".to_string());
        }
    }
    let mut slot = LIVE.lock().map_err(|_| "the recorder is busy")?;
    if slot.is_some() {
        // Somebody pressed the button while the device was opening: release it instead of
        // running two streams on one microphone.
        sink.stop.store(true, Ordering::Relaxed);
        let _ = handle.join();
        return Err("a recording is already running".to_string());
    }
    *slot = Some(Live { sink, started: Instant::now(), device: name.clone(), rate, channels, handle: Some(handle) });
    Ok(serde_json::json!({ "recording": true, "device": name, "fellBack": fell_back, "rate": rate, "channels": channels, "format": format_string(&format) }))
}

fn format_string(format: &cpal::SampleFormat) -> String {
    format!("{format:?}")
}

/// What the button shows while recording: the timer and the level.
#[tauri::command]
pub fn voice_state() -> Result<serde_json::Value, String> {
    let slot = LIVE.lock().map_err(|_| "the recorder is busy")?;
    let Some(live) = slot.as_ref() else {
        return Ok(serde_json::json!({ "recording": false, "seconds": 0.0, "level": 0.0, "samples": 0u64 }));
    };
    Ok(serde_json::json!({
        "recording": !live.sink.stop.load(Ordering::Relaxed),
        "seconds": live.started.elapsed().as_secs_f64(),
        "level": f32::from_bits(live.sink.level.load(Ordering::Relaxed)),
        "samples": live.sink.collected(),
        "limit": LIMIT_SECONDS,
    }))
}

/// Stop recording and hand the audio to the engine thread. Returns immediately; the
/// words arrive on `atria:voice`.
#[tauri::command]
pub fn voice_stop(app: tauri::AppHandle, pack: String, lang: String, beam: usize, threads: usize) -> Result<serde_json::Value, String> {
    let mut slot = LIVE.lock().map_err(|_| "the recorder is busy")?;
    let mut live = slot.take().ok_or_else(|| "nothing is recording".to_string())?;
    let seconds_taken = live.started.elapsed().as_secs_f64();
    let device = live.device.clone();
    // Release the slot before waiting for the capture thread: stopping can take a callback
    // or two, and a recorder that is already stopped must not keep `voice_state` waiting.
    drop(slot);
    finish(&mut live);
    if live.sink.failed.load(Ordering::Relaxed) {
        return Err("the microphone stopped in the middle of the recording".to_string());
    }
    let pcm = live.sink.pcm.lock().map(|mut buffer| std::mem::take(&mut *buffer)).map_err(|_| "the recording could not be read")?;
    let held = pcm.len();
    if seconds_taken < f64::from(SHORTEST_SECONDS) || held < usize::try_from(RATE / 5).unwrap() {
        return Ok(serde_json::json!({ "seconds": seconds_taken, "samples": held, "empty": true, "device": device }));
    }
    let asked = pack.trim().to_string();
    if crate::asr::find(&asked).is_none() {
        return Err(format!("Atria does not know a pack called {asked}"));
    }
    let task = Task { app, pcm, pack: asked, lang: lang.trim().to_lowercase(), beam, threads };
    if let Err(error) = submit(task) {
        return Err(error);
    }
    Ok(serde_json::json!({ "seconds": seconds_taken, "samples": held, "empty": false, "working": true, "device": device }))
}

/// Forget the recording without transcribing it: the button's right-click and the stop
/// path both land here.
#[tauri::command]
pub fn voice_abort() -> Result<serde_json::Value, String> {
    let mut slot = LIVE.lock().map_err(|_| "the recorder is busy")?;
    let Some(mut live) = slot.take() else { return Ok(serde_json::json!({ "cancelled": false })) };
    finish(&mut live);
    live.sink.pcm.lock().map(|mut buffer| buffer.clear()).ok();
    Ok(serde_json::json!({ "cancelled": true, "seconds": live.started.elapsed().as_secs_f64() }))
}

// ---------------------------------------------------------------------------
// recognition
// ---------------------------------------------------------------------------

struct Task {
    app: tauri::AppHandle,
    pcm: Vec<f32>,
    pack: String,
    lang: String,
    beam: usize,
    threads: usize,
}

static INBOX: Mutex<Option<std::sync::mpsc::Sender<Task>>> = Mutex::new(None);

/// The engine thread, started the first time there is something to transcribe. The pack
/// is read from disk on that thread, so a settings change can be honoured without ever
/// handing a model between threads.
fn submit(task: Task) -> Result<(), String> {
    let mut guard = INBOX.lock().map_err(|_| "the recognizer is busy")?;
    if guard.is_none() {
        let (tx, rx) = std::sync::mpsc::channel::<Task>();
        std::thread::Builder::new()
            .name("atria-asr-engine".into())
            .spawn(move || listen(rx))
            .map_err(|e| format!("the recognizer could not start: {e}"))?;
        *guard = Some(tx);
    }
    guard.as_ref().ok_or_else(|| "the recognizer could not start".to_string())?.send(task).map_err(|_| "the recognizer thread is gone. Try again.".to_string())
}

fn listen(rx: std::sync::mpsc::Receiver<Task>) {
    // One loaded pack, reloaded only when its name or the thread count changes: loading
    // reads 30 MB and takes seconds, and dictation must not pay that per sentence.
    let mut held: Option<(tinyasr::Models, String, usize)> = None;
    for task in rx.iter() {
        let dir = crate::asr::dir_of(&crate::commands::atria_root());
        let threads = task.threads.max(1);
        let beam = task.beam.max(1);
        let stale = match held.as_ref() {
            Some((_, have, at)) => *have != task.pack || *at != threads,
            None => true,
        };
        if stale {
            match load_models(&dir, &task.pack, threads) {
                Ok(models) => held = Some((models, task.pack.clone(), threads)),
                Err(error) => {
                    say(&task.app, &task.pack, "", "error", Some(error), None);
                    continue;
                }
            }
        }
        let Some((models, _, _)) = held.as_ref() else { continue };
        let owned: Vec<String> = models.langs().iter().map(|code| code.to_string()).collect();
        let refs: Vec<&str> = owned.iter().map(String::as_str).collect();
        let chosen = match pick_lang(&task.lang, &refs) {
            Some(found) => found,
            None => {
                say(&task.app, &task.pack, "", "error", Some(format!("the {} pack carries no language this build can name", task.pack)), None);
                continue;
            }
        };
        if !owned.iter().any(|have| *have == chosen) && owned.len() != 1 {
            // A language the pack does not have was asked for: name the one that was
            // actually used rather than writing words nobody spoke.
            let note = format!("{} is not in the {} pack, so this pass read {}.", task.lang, task.pack, chosen);
            say(&task.app, &task.pack, "", "note", None, Some(note));
        }
        say(&task.app, &task.pack, "", "start", None, None);
        let outcome = (|| -> Result<String, String> {
            let mut pass = tinyasr::Transcription::new(models, &chosen, beam).map_err(|e| format!("the pack refused {chosen}: {e}"))?;
            pass.push(&task.pcm);
            pass.finish();
            let mut pieces: Vec<Vec<tinyasr::Word>> = Vec::new();
            let mut last = Instant::now();
            for piece in pass.by_ref() {
                if piece.iter().any(|word| !word.text.trim().is_empty()) {
                    pieces.push(piece);
                    // Partial text while it decodes: a two-minute dictation should not
                    // look like a hung program.
                    if last.elapsed() > Duration::from_millis(220) {
                        let text = join_pieces(&pieces);
                        say(&task.app, &task.pack, &text, "text", None, None);
                        last = Instant::now();
                    }
                }
            }
            Ok(join_pieces(&pieces))
        })();
        match outcome {
            Ok(text) => say(&task.app, &task.pack, &text, "done", None, None),
            Err(error) => say(&task.app, &task.pack, "", "error", Some(error), None),
        }
    }
}

fn load_models(dir: &Path, pack: &str, threads: usize) -> Result<tinyasr::Models, String> {
    let item = crate::asr::find(pack).ok_or_else(|| format!("Atria does not know a pack called {pack}"))?;
    let asr = dir.join(crate::asr::stored(item));
    if !asr.exists() {
        return Err(format!("the {pack} pack is not downloaded yet"));
    }
    let vad = dir.join(crate::asr::stored(&crate::asr::CORE[0]));
    if !vad.exists() {
        return Err("the voice detector is not downloaded yet: it is the small file every pack needs".to_string());
    }
    let mut models = tinyasr::Models::load_file(&asr, &vad).map_err(|e| format!("the model could not be loaded: {e}"))?;
    // Paragraphs make the answer readable and nothing more: a missing or unreadable
    // file must never cost a person their transcription.
    let para = dir.join(crate::asr::stored(&crate::asr::CORE[1]));
    if para.exists() {
        if let Err(e) = models.set_para_file(Some(&para)) {
            eprintln!("the paragraph model was not used: {e}");
        }
    }
    models.set_threads(threads.max(1));
    Ok(models)
}

#[derive(Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct Spoken {
    pack: String,
    text: String,
    phase: String,
    error: Option<String>,
    note: Option<String>,
}

fn say(app: &tauri::AppHandle, pack: &str, text: &str, phase: &str, error: Option<String>, note: Option<String>) {
    use tauri::Emitter;
    let _ = app.emit(
        "atria:voice",
        Spoken { pack: pack.to_string(), text: text.to_string(), phase: phase.to_string(), error, note: note.filter(|value| !value.is_empty()) },
    );
}

/// Where the models are, what is installed, and what a dictation would use. One call, so
/// the settings page and the microphone button agree on the answer.
#[tauri::command]
pub fn voice_info(app: tauri::AppHandle, pack: String) -> Result<serde_json::Value, String> {
    let _ = &app;
    let root = crate::commands::atria_root();
    let dir = crate::asr::dir_of(&root);
    let mut installed: Vec<String> = Vec::new();
    let mut rows = Vec::new();
    for item in crate::asr::PACKS {
        let (state, bytes) = crate::asr::state_of(&dir, item);
        if state == "ready" {
            installed.push(item.id.to_string());
        }
        rows.push(serde_json::json!({ "id": item.id, "langs": item.langs, "state": state, "bytes": bytes }));
    }
    let chosen = pick_pack(&pack, &installed);
    let vad = crate::asr::state_of(&dir, &crate::asr::CORE[0]).0;
    let para = crate::asr::state_of(&dir, &crate::asr::CORE[1]).0;
    let langs = chosen.as_ref().and_then(|id| crate::asr::find(id)).map(|item| item.langs.iter().map(|code| code.to_string()).collect::<Vec<String>>()).unwrap_or_default();
    Ok(serde_json::json!({
        "dir": dir.to_string_lossy(),
        "installed": installed,
        "rows": rows,
        "pack": chosen,
        "asked": pack.trim().to_string(),
        "langs": langs,
        "vad": vad,
        "para": para,
        "ready": chosen.is_some() && vad == "ready",
        "recording": LIVE.lock().map(|slot| slot.is_some()).unwrap_or(false),
        "limit": LIMIT_SECONDS,
        "free": crate::asr::free_bytes(&dir),
    }))
}

/// Drop any recording left by a failed window close, so the device is released.
pub fn release() {
    if let Ok(mut slot) = LIVE.lock() {
        if let Some(mut live) = slot.take() {
            finish(&mut live);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ramp(len: usize) -> Vec<f32> {
        (0..len).map(|i| i as f32).collect()
    }

    #[test]
    fn a_48k_recording_becomes_exactly_one_third_as_many_samples() {
        // The number the whole feature rests on: 48 kHz to 16 kHz, and no drift.
        let mut done = Resampler::new(48_000);
        done.push(&ramp(4800), 1);
        let out = done.take();
        assert_eq!(out.len(), 1600, "4800 samples at 48 kHz are 100 ms, so 1600 at 16 kHz");
        assert_eq!(out[0], 0.0);
        assert_eq!(out[1], 3.0, "step 3 takes every third input sample whole");
        assert_eq!(out[999], 2997.0, "halfway through the buffer the phase must not have drifted");
        assert_eq!(out[1599], 4797.0);
        assert!((done.seconds() - 0.0).abs() < 1e-9, "take() empties the buffer");
    }

    #[test]
    fn an_odd_rate_lands_on_the_right_length_and_the_odd_chunk_sizes_too() {
        // 44.1 kHz is the common laptop case and the one that exposes rounding drift.
        let mut done = Resampler::new(44_100);
        done.push(&ramp(4410), 1);
        let out = done.take();
        assert_eq!(out.len(), 1600, "4410 samples at 44.1 kHz are 100 ms");
        assert!(out.windows(2).all(|w| w[1] >= w[0]), "a rising ramp must stay rising: {:?}", &out[..8]);
        assert!((out[100] - 275.625).abs() < 1e-4, "the 100th output sample sits at input 275.625, interpolated and not truncated: {}", out[100]);
        // The same audio in awkward pieces must give the very same numbers.
        let mut piece = Resampler::new(44_100);
        for part in ramp(4410).chunks(147) {
            piece.push(part, 1);
        }
        assert_eq!(piece.take(), out, "the chunk boundaries moved the samples");
    }

    #[test]
    fn callback_sizes_do_not_change_the_result() {
        // Drivers deliver 128, 1024 or 106 samples at a time. A seam here is a click in
        // the audio and later a wrong word in the transcript.
        let whole = ramp(4800);
        let mut once = Resampler::new(48_000);
        once.push(&whole, 1);
        let one = once.take();
        let mut many = Resampler::new(48_000);
        for part in whole.chunks(106) {
            many.push(part, 1);
        }
        let two = many.take();
        assert_eq!(one.len(), two.len(), "the count changed with the chunk size: {} vs {}", one.len(), two.len());
        let worst = one.iter().zip(two.iter()).map(|(a, b)| (a - b).abs()).fold(0.0f32, f32::max);
        assert_eq!(worst, 0.0, "the same audio converted in pieces gave different samples");
        assert_eq!(one, two);
    }

    #[test]
    fn a_stereo_microphone_becomes_one_channel_by_mixing() {
        let mut done = Resampler::new(16_000);
        let mut frames = Vec::new();
        for _ in 0..320 {
            frames.extend_from_slice(&[0.2, -0.2]);
        }
        done.push(&frames, 2);
        let out = done.take();
        assert_eq!(out.len(), 320, "stereo frames must not double the sample count");
        assert!(out.iter().all(|v| v.abs() < 1e-6), "opposite channels must cancel: {:?}", &out[..4]);
        let mut loud = Resampler::new(16_000);
        loud.push(&[0.5, 0.5, 0.5, 0.5], 2);
        assert_eq!(loud.take(), vec![0.5, 0.5], "the straight copy path lost the mix");
    }

    #[test]
    fn a_device_at_the_target_rate_is_copied_and_keeps_going() {
        let mut done = Resampler::new(RATE);
        done.push(&[0.25, 0.5], 1);
        assert_eq!(done.take(), vec![0.25, 0.5]);
        done.push(&[0.75], 1);
        assert_eq!(done.take(), vec![0.75], "the second callback was swallowed");
        done.push(&[], 1);
        assert!(done.take().is_empty(), "an empty callback must not invent samples");
    }

    #[test]
    fn the_meter_holds_a_peak_and_falls_instead_of_flickering() {
        assert_eq!(level(0.0, 0.0), 0.0, "silence reads as silence");
        assert_eq!(level(0.0, 1.0), 1.0, "full scale reads as full scale");
        assert_eq!(level(0.0, 4.0), 1.0, "a driver that overflows must not read past the end of the bar");
        assert_eq!(level(0.5, f32::NAN), 0.4, "a NaN chunk falls back to the decay, it must not freeze the meter");
        let after = level(1.0, 0.0);
        assert!((after - 0.8).abs() < 1e-6, "with nothing loud the meter falls to 80%: {after}");
        assert!(level(after, 0.0) < after, "the meter must keep falling");
        assert_eq!(peak_of(&[0.1, -0.6, 0.3]), 0.6, "the peak is taken on absolute value");
        assert_eq!(peak_of(&[0.1, f32::NAN, 0.2]), 0.2, "a NaN must not poison the level");
        assert_eq!(peak_of(&[]), 0.0);
    }

    #[test]
    fn five_minutes_is_the_most_a_recording_ever_holds() {
        let room = usize::try_from(RATE).unwrap() * LIMIT_SECONDS as usize;
        assert_eq!(room, 4_800_000, "the buffer is 18 MB of f32 and never more");
        assert_eq!(std::mem::size_of::<f32>() * room, 19_200_000);
        // The cutoff the callback enforces.
        assert_eq!(u64::from(RATE) * LIMIT_SECONDS, 4_800_000);
        assert!((f64::from(SHORTEST_SECONDS) * 5.0 - 2.0).abs() < 1e-6, "a quarter of a second is the shortest thing worth transcribing");
    }

    #[test]
    fn a_missing_microphone_falls_back_to_the_system_default() {
        let names = vec!["Headset (USB)".to_string(), "Realtek Microphone".to_string()];
        assert_eq!(choose_device(&names, "Headset (USB)", Some(1)), Some(("Headset (USB)", false)), "a saved name must be honoured");
        let gone = vec!["Realtek Microphone".to_string()];
        assert_eq!(choose_device(&gone, "Headset (USB)", Some(0)), Some(("Realtek Microphone", true)), "a device that vanished must fall back and say so");
        assert_eq!(choose_device(&names, "", Some(1)), Some(("Realtek Microphone", true)), "no preference means the default");
        assert_eq!(choose_device(&names, "  ", None), None, "with nothing to choose the answer is an error, not a silent recording");
        assert_eq!(choose_device(&gone, "Realtek Microphone", None), Some(("Realtek Microphone", false)));
        // A default index past the end of the list must not panic.
        assert_eq!(choose_device(&gone, "gone", Some(9)), None);
    }

    #[test]
    fn words_are_written_the_way_the_model_means_them() {
        let word = |text: &str, join: bool| tinyasr::Word { text: text.to_string(), start: 0.0, end: 0.0, join };
        let pieces = vec![
            vec![word("Hello", false), word(",", true), word("world", false)],
            vec![word("\n\n", true), word("Next", false), word(" line", false)],
        ];
        assert_eq!(join_pieces(&pieces), "Hello, world\n\nNext line");
        // Khmer and Chinese: pieces carry join = true and take no space between them.
        let glued = vec![vec![word("មុន", true), word("ខែ", true)]];
        assert_eq!(join_pieces(&glued), "មុនខែ");
        assert_eq!(join_pieces(&[]), "", "nothing said is nothing written");
        assert_eq!(join_pieces(&[vec![word("  ", false)]]), "", "a blank word is not a word");
        let fa = vec![vec![word("سلام", false), word("،", true), word("حالتان", false), word("چطور", false)]];
        assert_eq!(join_pieces(&fa), "سلام، حالتان چطور");
    }

    #[test]
    fn a_pack_without_the_chosen_language_falls_back_to_its_first_one() {
        let langs = ["en", "fa"];
        assert_eq!(pick_lang("fa", &langs).as_deref(), Some("fa"));
        assert_eq!(pick_lang("FA", &langs).as_deref(), Some("fa"), "a name typed in capitals is still the same language");
        assert_eq!(pick_lang("", &langs).as_deref(), Some("en"), "no preference takes the pack's own first language");
        assert_eq!(pick_lang("pt", &langs).as_deref(), Some("en"), "a language the pack does not have must not be promised");
        assert_eq!(pick_lang("en", &[]), None, "an empty pack has no answer at all");
    }

    #[test]
    fn dictation_only_offers_a_pack_that_is_actually_installed() {
        let installed = vec!["en-fa".to_string(), "ar".to_string()];
        assert_eq!(pick_pack("ar", &installed).as_deref(), Some("ar"));
        assert_eq!(pick_pack("", &installed).as_deref(), Some("en-fa"), "no preference takes the first installed pack");
        assert_eq!(pick_pack("zh", &installed), None, "a pack that was never downloaded cannot be dictated with");
        assert_eq!(pick_pack("zh", &[]), None);
        assert_eq!(pick_pack("", &[]), None);
    }

    #[test]
    fn a_recording_writes_the_file_the_recognizer_reads() {
        let file = wav_mono(&[0.0, 0.5, -0.5], RATE);
        assert_eq!(&file[0..4], b"RIFF");
        assert_eq!(&file[8..12], b"WAVE");
        assert_eq!(&file[12..16], b"fmt ");
        assert_eq!(&file[20..22], &1u16.to_le_bytes(), "PCM, not float");
        assert_eq!(&file[22..24], &1u16.to_le_bytes(), "one channel");
        assert_eq!(&file[24..28], &RATE.to_le_bytes(), "the rate the model reads");
        assert_eq!(&file[28..32], &(RATE * 2).to_le_bytes(), "two bytes per sample at the model rate");
        assert_eq!(&file[32..34], &2u16.to_le_bytes(), "block align is two bytes for mono 16 bit");
        assert_eq!(&file[34..36], &16u16.to_le_bytes(), "sixteen bits a sample");
        assert_eq!(&file[36..40], b"data");
        assert_eq!(&file[40..44], &6u32.to_le_bytes(), "three samples of two bytes");
        assert_eq!(file.len(), 44 + 6, "3 samples of 16 bit after a 44 byte header");
        let sample = |at: usize| i16::from_le_bytes([file[44 + at * 2], file[45 + at * 2]]) as f32 / 32768.0;
        assert!(sample(0).abs() < 1e-6 && (sample(1) - 0.5).abs() < 1e-6 && (sample(2) + 0.5).abs() < 1e-6, "the samples must survive the round trip");
        assert_eq!(wav_mono(&[], RATE).len(), 44, "an empty recording is still a readable file");
        // Something outside the range is clamped, not wrapped into noise.
        let wild = wav_mono(&[2.0, -2.0, 9.0], RATE);
        let mut want = Vec::new();
        want.extend_from_slice(&32767i16.to_le_bytes());
        want.extend_from_slice(&(-32768i16).to_le_bytes());
        want.extend_from_slice(&32767i16.to_le_bytes());
        assert_eq!(&wild[44..], &want[..], "a sample past full scale must pin, not wrap");
    }

    #[test]
    fn a_sink_gathers_mixes_and_stops_at_the_limit() {
        let sink = Arc::new(Sink {
            channels: 2,
            mix: Mutex::new(Resampler::new(16_000)),
            pcm: Mutex::new(Vec::new()),
            level: AtomicU32::new(0),
            samples: AtomicU64::new(0),
            stop: AtomicBool::new(false),
            failed: AtomicBool::new(false),
        });
        sink.deliver(&[0.5, 0.5, 0.5, 0.5]);
        assert_eq!(sink.collected(), 2, "four interleaved samples are two stereo frames");
        assert_eq!(*sink.pcm.lock().unwrap(), vec![0.5, 0.5], "the buffer holds model audio, not device audio");
        assert!((f32::from_bits(sink.level.load(Ordering::Relaxed)) - 0.5).abs() < 1e-6, "the meter shows what the mic actually heard");
        sink.deliver(&[]);
        assert_eq!(sink.collected(), 2, "an empty callback adds nothing");
        // The limit is enforced where the samples arrive, not in the UI — and it is the
        // buffer that is capped, not the counter: the counter is a convenience for the
        // meter, and a driver that delivered a hundred callbacks before the button was
        // pressed must not get a hundred seconds of grace.
        let room = usize::try_from(RATE).unwrap() * LIMIT_SECONDS as usize;
        let big = Arc::new(Sink {
            channels: 1,
            mix: Mutex::new(Resampler::new(RATE)),
            pcm: Mutex::new(vec![0.0f32; room]),
            level: AtomicU32::new(0),
            samples: AtomicU64::new(0),
            stop: AtomicBool::new(false),
            failed: AtomicBool::new(false),
        });
        assert_eq!(big.collected(), 0, "the buffer was filled behind the sink's back");
        big.deliver(&[0.1]);
        assert!(big.stop.load(Ordering::Relaxed), "five minutes of audio must end the recording by itself");
        assert_eq!(big.collected(), 1, "the counter counts what arrived here, not what was held before");
    }
}
