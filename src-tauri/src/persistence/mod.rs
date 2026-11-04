pub mod credentials;

use crate::error::{AppError, AppResult};
use crate::window_manager::geometry::{Edge, Rect};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

pub const DEFAULT_SHORTCUT: &str = "Ctrl+Shift+Space";

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub enum Layout {
    #[default]
    Floating,
    Mini,
    Docked,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub enum StartupMode {
    #[default]
    Last,
    Floating,
    Mini,
    Docked,
    Hidden,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub enum SpotifyMode {
    #[default]
    Embed,
    Account,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub enum VisualizerStyle {
    #[default]
    Orbit,
    Pulse,
    Particle,
    Flux,
}

/// How the main window is drawn: see-through with the desktop blurred behind it,
/// tinted by the wallpaper (Windows Mica), or opaque.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub enum Appearance {
    #[default]
    Glass,
    Frosted,
    Solid,
}

/// A video as shown in history and the queue. Values come from YouTube responses or
/// oEmbed and are re-checked by `Preferences::sanitized` before being stored.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct VideoItem {
    pub id: String,
    pub title: String,
    pub channel: String,
    pub thumbnail: Option<String>,
    pub duration_seconds: Option<u32>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct AfterglowPrefs {
    pub style: VisualizerStyle,
    /// How strongly visuals react, 0 to 1.
    pub intensity: f64,
    pub brightness: f64,
    /// How dark the screen gets behind the player, 0.5 to 1.
    pub dim: f64,
    /// `#rrggbb`, used when artwork colours are off or unavailable.
    pub color: String,
    pub sync_artwork: bool,
    pub sensitivity: f64,
    pub bass_low_hz: u32,
    pub bass_high_hz: u32,
    pub capture_enabled: bool,
    pub reduced_flashing: bool,
    pub always_show_controls: bool,
    /// Time-synced lyrics beside the artwork, when the song has them.
    pub lyrics: bool,
}

impl Default for AfterglowPrefs {
    fn default() -> Self {
        Self {
            style: VisualizerStyle::default(),
            intensity: 0.7,
            brightness: 0.8,
            dim: 0.9,
            color: "#8b6cff".to_string(),
            sync_artwork: true,
            sensitivity: 1.0,
            bass_low_hz: 20,
            bass_high_hz: 150,
            capture_enabled: true,
            reduced_flashing: true,
            always_show_controls: false,
            lyrics: true,
        }
    }
}

/// Everything the shell may change through `prefs_update`. Nothing security
/// sensitive belongs in here: credentials and the shortcut have their own validated
/// commands, and URLs are re-validated whenever they are used.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct Preferences {
    pub startup_mode: StartupMode,
    pub last_module: Option<String>,
    pub pause_video_on_hide: bool,
    pub exclusive_audio: bool,
    pub reduced_motion: bool,
    pub appearance: Appearance,
    /// Lets Windows maximize the floating window or snap it over the whole screen.
    /// Off by default: a companion window that suddenly covers everything is a nuisance.
    pub allow_fill_screen: bool,
    pub dock_expand_on_hover: bool,
    pub spotify_mode: SpotifyMode,
    pub spotify_last_url: Option<String>,
    pub youtube_last_url: Option<String>,
    pub youtube_volume: u8,
    pub video_history: Vec<VideoItem>,
    pub video_queue: Vec<VideoItem>,
    pub afterglow: AfterglowPrefs,
}

impl Default for Preferences {
    fn default() -> Self {
        Self {
            startup_mode: StartupMode::default(),
            last_module: None,
            pause_video_on_hide: false,
            exclusive_audio: true,
            reduced_motion: false,
            appearance: Appearance::default(),
            allow_fill_screen: false,
            dock_expand_on_hover: true,
            spotify_mode: SpotifyMode::default(),
            spotify_last_url: None,
            youtube_last_url: None,
            youtube_volume: 70,
            video_history: Vec::new(),
            video_queue: Vec::new(),
            afterglow: AfterglowPrefs::default(),
        }
    }
}

const MAX_HISTORY: usize = 40;
const MAX_QUEUE: usize = 100;

fn clean_text(text: &str, max: usize) -> String {
    text.chars().filter(|c| !c.is_control()).take(max).collect()
}

fn clean_video(item: &VideoItem) -> Option<VideoItem> {
    let valid_id = item.id.len() == 11 && item.id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_');
    valid_id.then(|| VideoItem {
        id: item.id.clone(),
        title: clean_text(&item.title, 200),
        channel: clean_text(&item.channel, 100),
        // Only YouTube's image host is allowed by the shell's CSP anyway.
        thumbnail: item.thumbnail.clone().filter(|t| t.starts_with("https://i.ytimg.com/") && t.len() < 300),
        duration_seconds: item.duration_seconds.filter(|d| *d < 48 * 3600),
    })
}

impl Preferences {
    /// Clamps every value into range. Called on whatever the UI sends, so a bad
    /// value can't be stored and break the next launch.
    pub fn sanitized(mut self) -> Self {
        self.youtube_volume = self.youtube_volume.min(100);
        self.video_history = self.video_history.iter().filter_map(clean_video).take(MAX_HISTORY).collect();
        self.video_queue = self.video_queue.iter().filter_map(clean_video).take(MAX_QUEUE).collect();
        let a = &mut self.afterglow;
        a.intensity = a.intensity.clamp(0.0, 1.0);
        a.brightness = a.brightness.clamp(0.1, 1.0);
        a.dim = a.dim.clamp(0.5, 1.0);
        a.sensitivity = a.sensitivity.clamp(0.25, 3.0);
        a.bass_low_hz = a.bass_low_hz.clamp(20, 300);
        a.bass_high_hz = a.bass_high_hz.clamp(a.bass_low_hz + 10, 500);
        let is_hex = a.color.len() == 7 && a.color.starts_with('#') && a.color[1..].bytes().all(|b| b.is_ascii_hexdigit());
        if !is_hex {
            a.color = AfterglowPrefs::default().color;
        }
        self
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct DockConfig {
    pub edge: Edge,
    pub monitor: Option<String>,
    /// Position of the window along the edge, from 0.0 (start) to 1.0 (end).
    pub offset: f64,
    pub pinned: bool,
    pub expanded_width: u32,
    pub expanded_height: u32,
}

impl Default for DockConfig {
    fn default() -> Self {
        Self {
            edge: Edge::Right,
            monitor: None,
            offset: 0.5,
            pinned: false,
            expanded_width: 400,
            expanded_height: 640,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct WindowPersist {
    pub layout: Layout,
    pub always_on_top: bool,
    /// Outer rectangle in physical pixels.
    pub floating: Option<Rect>,
    pub mini_position: Option<(i32, i32)>,
    pub dock: DockConfig,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct Settings {
    pub version: u32,
    pub prefs: Preferences,
    pub window: WindowPersist,
    pub shortcut: String,
    pub spotify_client_id: Option<String>,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            version: SETTINGS_VERSION,
            prefs: Preferences::default(),
            window: WindowPersist {
                always_on_top: true,
                ..Default::default()
            },
            shortcut: DEFAULT_SHORTCUT.to_string(),
            spotify_client_id: None,
        }
    }
}

pub const SETTINGS_VERSION: u32 = 2;

/// Upgrades settings written by older versions.
fn migrate(mut settings: Settings) -> Settings {
    if settings.version < 2 {
        // Version 1 paused YouTube whenever the window was hidden, which made hiding
        // look like a playback bug. Hiding no longer stops anything unless chosen.
        settings.prefs.pause_video_on_hide = false;
    }
    settings.version = SETTINGS_VERSION;
    settings.prefs = settings.prefs.sanitized();
    settings
}

/// Reads settings, moving an unreadable file aside rather than failing the launch.
fn load_from(path: &Path) -> Settings {
    match fs::read_to_string(path) {
        Ok(text) => serde_json::from_str(&text).map(migrate).unwrap_or_else(|e| {
            log::warn!("settings unreadable, using defaults: {e}");
            let _ = fs::rename(path, path.with_extension("corrupt.json"));
            Settings::default()
        }),
        Err(_) => Settings::default(),
    }
}

/// Writes through a sibling temp file so a crash can't leave a truncated file.
fn write_atomic(path: &Path, settings: &Settings) -> std::io::Result<()> {
    if let Some(dir) = path.parent() {
        fs::create_dir_all(dir)?;
    }
    let tmp = path.with_extension("json.tmp");
    fs::write(&tmp, serde_json::to_vec_pretty(settings)?)?;
    fs::rename(&tmp, path)
}

/// Applies a partial JSON object over `prefs`. Going through serde means a wrong
/// type or an unknown enum value is rejected rather than stored.
pub fn merge_prefs(prefs: &Preferences, patch: Value) -> AppResult<Preferences> {
    let Value::Object(patch) = patch else {
        return Err(AppError::new("invalid_prefs", "Preferences patch must be an object."));
    };
    let mut current = serde_json::to_value(prefs).map_err(|e| AppError::new("invalid_prefs", e.to_string()))?;
    let target = current.as_object_mut().expect("Preferences serializes to an object");
    for (key, value) in patch {
        let Some(existing) = target.get_mut(&key) else {
            return Err(AppError::new("invalid_prefs", format!("Unknown preference: {key}")));
        };
        // Nested groups such as `afterglow` merge field by field, so the UI can send
        // only what changed. Unknown nested fields are rejected the same way.
        match (existing, value) {
            (Value::Object(existing), Value::Object(fields)) => {
                for (field, value) in fields {
                    if !existing.contains_key(&field) {
                        return Err(AppError::new("invalid_prefs", format!("Unknown preference: {key}.{field}")));
                    }
                    existing.insert(field, value);
                }
            }
            (existing, value) => *existing = value,
        }
    }
    serde_json::from_value::<Preferences>(current)
        .map(Preferences::sanitized)
        .map_err(|e| AppError::new("invalid_prefs", e.to_string()))
}

pub struct SettingsStore {
    path: PathBuf,
    inner: Mutex<Settings>,
    generation: Arc<AtomicU64>,
}

impl SettingsStore {
    pub fn load(path: PathBuf) -> Self {
        let settings = load_from(&path);
        Self {
            path,
            inner: Mutex::new(settings),
            generation: Arc::new(AtomicU64::new(0)),
        }
    }

    pub fn get(&self) -> Settings {
        self.inner.lock().unwrap().clone()
    }

    /// Mutates settings and schedules a save. Window moves arrive in bursts, so
    /// the disk write waits for half a second of quiet.
    pub fn update<T>(&self, change: impl FnOnce(&mut Settings) -> T) -> T {
        let out = change(&mut self.inner.lock().unwrap());
        let generation = self.generation.fetch_add(1, Ordering::SeqCst) + 1;
        let latest = self.generation.clone();
        let path = self.path.clone();
        let snapshot = self.get();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(Duration::from_millis(500)).await;
            if latest.load(Ordering::SeqCst) == generation {
                if let Err(e) = write_atomic(&path, &snapshot) {
                    log::error!("could not save settings: {e}");
                }
            }
        });
        out
    }

    /// Writes immediately. Called on quit, where a pending delayed save would be lost.
    pub fn flush(&self) {
        self.generation.fetch_add(1, Ordering::SeqCst);
        if let Err(e) = write_atomic(&self.path, &self.get()) {
            log::error!("could not save settings: {e}");
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn temp_path(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("sideplay-test-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir.join("settings.json")
    }

    #[test]
    fn round_trips_through_disk() {
        let path = temp_path("roundtrip");
        let mut s = Settings::default();
        s.prefs.afterglow.style = VisualizerStyle::Flux;
        s.window.floating = Some(Rect { x: -1200, y: 40, w: 500, h: 700 });
        s.window.dock.edge = Edge::Top;
        write_atomic(&path, &s).unwrap();
        assert_eq!(load_from(&path), s);
    }

    #[test]
    fn corrupt_file_falls_back_and_is_kept_aside() {
        let path = temp_path("corrupt");
        fs::write(&path, "{not json").unwrap();
        assert_eq!(load_from(&path), Settings::default());
        assert!(path.with_extension("corrupt.json").exists());
    }

    #[test]
    fn version_1_files_are_migrated() {
        // A real V1 file: removed fields are ignored, the hide behaviour is reset.
        let path = temp_path("v1");
        fs::write(&path, r#"{"version":1,"prefs":{"theme":"light","youtubeMode":"browse","pauseVideoOnHide":true,"youtubeVolume":40},"shortcut":"Ctrl+Alt+KeyK"}"#).unwrap();
        let s = load_from(&path);
        assert_eq!(s.version, SETTINGS_VERSION);
        assert!(!s.prefs.pause_video_on_hide);
        assert_eq!(s.prefs.youtube_volume, 40);
        assert_eq!(s.shortcut, "Ctrl+Alt+KeyK");
        assert_eq!(s.prefs.afterglow, AfterglowPrefs::default());
    }

    #[test]
    fn a_version_2_choice_to_pause_is_kept() {
        let path = temp_path("v2");
        fs::write(&path, r#"{"version":2,"prefs":{"pauseVideoOnHide":true}}"#).unwrap();
        assert!(load_from(&path).prefs.pause_video_on_hide);
    }

    #[test]
    fn merge_applies_valid_and_rejects_invalid() {
        let prefs = Preferences::default();
        let merged = merge_prefs(&prefs, json!({"lastModule": "youtube", "afterglow": {"style": "pulse"}})).unwrap();
        assert_eq!(merged.last_module.as_deref(), Some("youtube"));
        assert_eq!(merged.afterglow.style, VisualizerStyle::Pulse);
        // Fields not in the patch keep their values.
        assert_eq!(merged.afterglow.intensity, AfterglowPrefs::default().intensity);
        assert!(merge_prefs(&prefs, json!({"afterglow": {"style": "strobe"}})).is_err());
        assert!(merge_prefs(&prefs, json!({"afterglow": {"nope": 1}})).is_err());
        assert!(merge_prefs(&prefs, json!({"nope": 1})).is_err());
        assert!(merge_prefs(&prefs, json!([1])).is_err());
    }

    #[test]
    fn out_of_range_values_are_clamped() {
        let prefs = Preferences::default();
        let merged = merge_prefs(
            &prefs,
            json!({"afterglow": {"intensity": 9.0, "dim": 0.0, "color": "red;}", "bassLowHz": 200, "bassHighHz": 100}}),
        )
        .unwrap();
        let a = merged.afterglow;
        assert_eq!(a.intensity, 1.0);
        assert_eq!(a.dim, 0.5);
        assert_eq!(a.color, AfterglowPrefs::default().color);
        assert!(a.bass_high_hz > a.bass_low_hz);
    }

    #[test]
    fn video_lists_are_validated() {
        let good = json!({"id": "dQw4w9WgXcQ", "title": "T", "channel": "C", "thumbnail": "https://i.ytimg.com/vi/x/mq.jpg", "durationSeconds": 212});
        let bad_id = json!({"id": "x\"><script>", "title": "T", "channel": "C", "thumbnail": null, "durationSeconds": null});
        let bad_thumb = json!({"id": "dQw4w9WgXcQ", "title": "T", "channel": "C", "thumbnail": "https://evil.example/x.jpg", "durationSeconds": null});
        let merged = merge_prefs(&Preferences::default(), json!({"videoQueue": [good, bad_id, bad_thumb]})).unwrap();
        assert_eq!(merged.video_queue.len(), 2);
        assert_eq!(merged.video_queue[1].thumbnail, None);
    }
}
