//! Thin command layer: argument shapes and delegation, with the logic elsewhere.
//! Commands that create or close webviews are `async` so they run off the main
//! thread, because doing that work on the main thread deadlocks on Windows.

use crate::error::{AppError, AppResult};
use crate::persistence::{merge_prefs, Layout, Preferences, SettingsStore};
use crate::services::media_url::{self, ParsedMedia};
use crate::services::spotify::api::{Control, Device, Item, Page, Playback, SearchKind, Track};
use crate::services::spotify::{valid_client_id, SpotifyService, SpotifyStatus};
use crate::shortcuts::{ShortcutManager, ShortcutStatus};
use crate::afterglow;
use crate::audio::{analysis::Frame, AudioEngine, CaptureRequest, CaptureStatus};
use crate::persistence::VideoItem;
use crate::services::lyrics::{Lyrics, LyricsQuery, LyricsService};
use crate::services::youtube_api::YoutubeApi;
use crate::surfaces::{self, Bounds, MediaCommand, MediaKind};
use tauri::ipc::Channel;
use crate::window_manager::geometry::Edge;
use crate::window_manager::{MiniVariant, MonitorInfo, WindowManager, WindowState};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::{AppHandle, State};
use tauri_plugin_opener::OpenerExt;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Bootstrap {
    version: String,
    window: WindowState,
    prefs: Preferences,
    shortcut: ShortcutStatus,
    spotify: SpotifyStatus,
    spotify_client_id: Option<String>,
    youtube_api_key: bool,
    afterglow_open: bool,
}

#[tauri::command]
pub fn get_bootstrap(
    app: AppHandle,
    windows: State<WindowManager>,
    settings: State<SettingsStore>,
    shortcuts: State<ShortcutManager>,
    spotify: State<SpotifyService>,
) -> Bootstrap {
    let current = settings.get();
    Bootstrap {
        version: app.package_info().version.to_string(),
        window: windows.state(&app),
        prefs: current.prefs,
        shortcut: shortcuts.status(),
        spotify: spotify.status(),
        spotify_client_id: current.spotify_client_id,
        youtube_api_key: YoutubeApi::has_key(),
        afterglow_open: afterglow::is_open(&app),
    }
}

#[tauri::command]
pub fn app_ready(app: AppHandle, windows: State<WindowManager>) -> AppResult<()> {
    windows.app_ready(&app)
}

#[tauri::command]
pub fn app_quit(app: AppHandle, settings: State<SettingsStore>) {
    settings.flush();
    app.exit(0);
}

#[tauri::command]
pub fn prefs_update(app: AppHandle, patch: Value, settings: State<SettingsStore>, windows: State<WindowManager>) -> AppResult<Preferences> {
    let previous = settings.get().prefs;
    let next = merge_prefs(&previous, patch)?;
    settings.update(|s| s.prefs = next.clone());
    if next.appearance != previous.appearance {
        crate::window_manager::apply_appearance(&app, next.appearance)?;
    }
    if next.allow_fill_screen != previous.allow_fill_screen {
        windows.set_allow_fill(&app, next.allow_fill_screen)?;
    }
    Ok(next)
}

#[tauri::command]
pub fn shortcut_set(app: AppHandle, accelerator: String, shortcuts: State<ShortcutManager>) -> AppResult<ShortcutStatus> {
    shortcuts.change(&app, &accelerator)
}

#[tauri::command]
pub fn open_external(app: AppHandle, url: String) -> AppResult<()> {
    surfaces::open_external(&app, &url)
}

#[tauri::command]
pub async fn window_set_layout(app: AppHandle, layout: Layout, variant: Option<MiniVariant>, windows: State<'_, WindowManager>) -> AppResult<()> {
    windows.set_layout(&app, layout, variant)
}

#[tauri::command]
pub fn window_set_always_on_top(app: AppHandle, value: bool, windows: State<WindowManager>) -> AppResult<()> {
    windows.set_always_on_top(&app, value)
}

#[tauri::command]
pub fn window_hide(app: AppHandle, windows: State<WindowManager>) -> AppResult<()> {
    windows.hide(&app)
}

#[tauri::command]
pub async fn window_dock(app: AppHandle, edge: Option<Edge>, monitor: Option<String>, windows: State<'_, WindowManager>) -> AppResult<()> {
    windows.dock(&app, edge, monitor)
}

#[tauri::command]
pub async fn window_undock(app: AppHandle, windows: State<'_, WindowManager>) -> AppResult<()> {
    windows.set_layout(&app, Layout::Floating, None)
}

#[tauri::command]
pub async fn window_dock_expand(app: AppHandle, windows: State<'_, WindowManager>) -> AppResult<()> {
    windows.dock_expand(&app)
}

#[tauri::command]
pub async fn window_dock_collapse(app: AppHandle, windows: State<'_, WindowManager>) -> AppResult<()> {
    windows.dock_collapse(&app)
}

#[tauri::command]
pub async fn window_dock_set_pinned(app: AppHandle, pinned: bool, windows: State<'_, WindowManager>) -> AppResult<()> {
    windows.dock_set_pinned(&app, pinned)
}

#[tauri::command]
pub async fn window_monitors(app: AppHandle, windows: State<'_, WindowManager>) -> AppResult<Vec<MonitorInfo>> {
    windows.monitors(&app)
}

#[tauri::command]
pub async fn surface_show(app: AppHandle, kind: MediaKind, bounds: Bounds) -> AppResult<()> {
    surfaces::show_media(&app, kind, bounds)
}

#[tauri::command]
pub async fn surface_hide(app: AppHandle, kind: MediaKind) -> AppResult<()> {
    surfaces::hide_media(&app, kind)
}

#[tauri::command]
pub async fn surface_close(app: AppHandle, kind: MediaKind) -> AppResult<()> {
    surfaces::close_media(&app, kind)
}

#[tauri::command]
pub async fn media_command(app: AppHandle, kind: MediaKind, command: MediaCommand) -> AppResult<()> {
    surfaces::media_command(&app, kind, &command)
}

#[tauri::command]
pub fn media_parse_url(kind: MediaKind, input: String) -> AppResult<ParsedMedia> {
    match kind {
        MediaKind::Youtube => media_url::parse_youtube(&input),
        MediaKind::Spotify | MediaKind::SpotifyDevice => media_url::parse_spotify(&input),
    }
}

#[derive(Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct MediaMetadata {
    title: Option<String>,
    #[serde(alias = "author_name")]
    author: Option<String>,
    #[serde(alias = "thumbnail_url")]
    thumbnail: Option<String>,
}

/// Title and artwork through the public oEmbed endpoints. Works without an account.
/// A failure just means the UI shows less, so it's reported, not treated as fatal.
#[tauri::command]
pub async fn media_metadata(kind: MediaKind, url: String, spotify: State<'_, SpotifyService>) -> AppResult<MediaMetadata> {
    let media = match kind {
        MediaKind::Youtube => media_url::parse_youtube(&url)?,
        MediaKind::Spotify | MediaKind::SpotifyDevice => media_url::parse_spotify(&url)?,
    };
    let response = spotify
        .http
        .get(media_url::oembed_url(&media))
        .send()
        .await
        .map_err(|_| AppError::new("network", "Couldn't load details for this item."))?;
    if !response.status().is_success() {
        return Err(AppError::new("metadata_unavailable", "No details are available for this item."));
    }
    let mut metadata: MediaMetadata = response
        .json()
        .await
        .map_err(|_| AppError::new("metadata_unavailable", "No details are available for this item."))?;
    metadata.thumbnail = metadata.thumbnail.filter(|t| t.starts_with("https://"));
    Ok(metadata)
}

#[tauri::command]
pub async fn clear_web_data(app: AppHandle) -> AppResult<()> {
    surfaces::clear_web_data(&app)
}

#[tauri::command]
pub fn spotify_status(spotify: State<SpotifyService>) -> SpotifyStatus {
    spotify.status()
}

#[tauri::command]
pub fn spotify_set_client_id(client_id: Option<String>, spotify: State<SpotifyService>, settings: State<SettingsStore>) -> AppResult<SpotifyStatus> {
    let cleaned = client_id.map(|id| id.trim().to_string()).filter(|id| !id.is_empty());
    if let Some(id) = &cleaned {
        if !valid_client_id(id) {
            return Err(AppError::new("spotify_invalid_client", "A Spotify Client ID is 32 letters and numbers. Copy it from your app's page in the developer dashboard."));
        }
    }
    if let Some(id) = &cleaned {
        crate::services::spotify::WindowsVault::migrate_legacy(id);
    }
    spotify.set_client_id(cleaned.clone());
    settings.update(|s| s.spotify_client_id = cleaned);
    Ok(spotify.status())
}

#[tauri::command]
pub async fn spotify_connect(app: AppHandle, spotify: State<'_, SpotifyService>) -> AppResult<SpotifyStatus> {
    spotify
        .connect(|url| {
            app.opener()
                .open_url(url.as_str(), None::<&str>)
                .map_err(|e| AppError::new("native", format!("Couldn't open the browser: {e}")))
        })
        .await?;
    Ok(spotify.status())
}

#[tauri::command]
pub fn spotify_cancel_connect(spotify: State<SpotifyService>) {
    spotify.cancel_connect();
}

#[tauri::command]
pub async fn spotify_disconnect(spotify: State<'_, SpotifyService>) -> AppResult<SpotifyStatus> {
    spotify.disconnect().await?;
    Ok(spotify.status())
}

#[tauri::command]
pub async fn spotify_playback(spotify: State<'_, SpotifyService>) -> AppResult<Option<Playback>> {
    spotify.playback().await
}

#[tauri::command]
pub async fn spotify_control(control: Control, spotify: State<'_, SpotifyService>) -> AppResult<()> {
    spotify.control(control).await
}

#[tauri::command]
pub async fn spotify_devices(spotify: State<'_, SpotifyService>) -> AppResult<Vec<Device>> {
    spotify.devices().await
}

#[tauri::command]
pub async fn spotify_transfer(device_id: String, play: Option<bool>, spotify: State<'_, SpotifyService>) -> AppResult<()> {
    spotify.transfer(&device_id, play.unwrap_or(true)).await
}

#[tauri::command]
pub async fn spotify_play(uri: String, device_id: Option<String>, offset: Option<u32>, spotify: State<'_, SpotifyService>) -> AppResult<()> {
    let ParsedMedia::Spotify { uri, entity, .. } = media_url::parse_spotify(&uri)? else {
        unreachable!("parse_spotify only returns Spotify")
    };
    if device_id.as_deref().is_some_and(|id| id.is_empty() || id.len() > 64 || !id.bytes().all(|b| b.is_ascii_alphanumeric())) {
        return Err(AppError::new("invalid_device", "That isn't a Spotify device."));
    }
    if offset.is_some() && entity != "album" {
        return Err(AppError::new("invalid_album", "Choose a track from an album."));
    }
    spotify.play_uri(&uri, device_id.as_deref(), offset).await
}

/// Time-synced lyrics for what's playing, for AFTERGLOW. `None` when none exist.
#[tauri::command]
pub async fn lyrics_find(query: LyricsQuery, lyrics: State<'_, LyricsService>) -> AppResult<Option<Lyrics>> {
    lyrics.find(&query).await
}

/// Starts SIDEPLAY's own Spotify device, so music plays here without another app.
#[tauri::command]
pub async fn spotify_device_start(app: AppHandle) -> AppResult<()> {
    surfaces::start_device(&app)
}

/// Play, pause, skip, seek and volume on SIDEPLAY's own device, which act at once.
#[tauri::command]
pub async fn spotify_device_command(app: AppHandle, command: MediaCommand) -> AppResult<()> {
    surfaces::media_command(&app, MediaKind::SpotifyDevice, &command)
}

#[tauri::command]
pub async fn spotify_device_stop(app: AppHandle) -> AppResult<()> {
    surfaces::close_media(&app, MediaKind::SpotifyDevice)
}

#[tauri::command]
pub async fn spotify_search(query: String, kind: SearchKind, spotify: State<'_, SpotifyService>) -> AppResult<Vec<Item>> {
    spotify.search(&query, kind).await
}

#[tauri::command]
pub async fn spotify_album_tracks(uri: String, spotify: State<'_, SpotifyService>) -> AppResult<Vec<Track>> {
    match media_url::parse_spotify(&uri)? {
        ParsedMedia::Spotify { entity, id, .. } if entity == "album" => spotify.album_tracks(&id).await,
        _ => Err(AppError::new("invalid_album", "Choose a Spotify album.")),
    }
}

#[tauri::command]
pub async fn spotify_liked_tracks(offset: u32, spotify: State<'_, SpotifyService>) -> AppResult<Page<Track>> {
    spotify.liked_tracks(offset).await
}

fn spotify_track_uri(input: &str) -> AppResult<String> {
    match media_url::parse_spotify(input)? {
        ParsedMedia::Spotify { entity, uri, .. } if entity == "track" => Ok(uri),
        _ => Err(AppError::new("invalid_track", "Choose a Spotify song.")),
    }
}

#[tauri::command]
pub async fn spotify_tracks_liked(uris: Vec<String>, spotify: State<'_, SpotifyService>) -> AppResult<Vec<bool>> {
    if uris.is_empty() || uris.len() > 40 {
        return Err(AppError::new("invalid_tracks", "Choose between 1 and 40 Spotify songs."));
    }
    let uris = uris.iter().map(|uri| spotify_track_uri(uri)).collect::<AppResult<Vec<_>>>()?;
    spotify.tracks_liked(&uris).await
}

#[tauri::command]
pub async fn spotify_set_track_liked(uri: String, liked: bool, spotify: State<'_, SpotifyService>) -> AppResult<()> {
    spotify.set_track_liked(spotify_track_uri(&uri)?, liked).await
}

#[tauri::command]
pub async fn spotify_saved_albums(offset: u32, spotify: State<'_, SpotifyService>) -> AppResult<Page<Item>> {
    spotify.saved_albums(offset).await
}

#[tauri::command]
pub fn window_minimize(app: AppHandle, windows: State<WindowManager>) -> AppResult<()> {
    windows.minimize(&app)
}

#[tauri::command]
pub async fn window_set_fullscreen(app: AppHandle, value: bool, windows: State<'_, WindowManager>) -> AppResult<()> {
    windows.set_fullscreen(&app, value)
}

#[tauri::command]
pub async fn afterglow_open(app: AppHandle) -> AppResult<()> {
    afterglow::open(&app)
}

#[tauri::command]
pub async fn afterglow_ready(app: AppHandle) -> AppResult<()> {
    afterglow::ready(&app)
}

#[tauri::command]
pub async fn afterglow_close(app: AppHandle) -> AppResult<()> {
    afterglow::close(&app)
}

/// Streams analysis frames over on_frame until the overlay stops it or closes.
#[tauri::command]
pub fn audio_start(request: CaptureRequest, on_frame: Channel<Frame>, audio: State<AudioEngine>) -> AppResult<()> {
    audio.start(request, on_frame)
}

#[tauri::command]
pub fn audio_stop(audio: State<AudioEngine>) {
    audio.stop();
}

#[tauri::command]
pub fn audio_status(audio: State<AudioEngine>) -> CaptureStatus {
    audio.status()
}

#[tauri::command]
pub async fn youtube_set_api_key(key: Option<String>, youtube: State<'_, YoutubeApi>) -> AppResult<bool> {
    match key.map(|k| k.trim().to_string()).filter(|k| !k.is_empty()) {
        Some(key) => youtube.set_key(&key).await.map(|_| true),
        None => YoutubeApi::clear_key().map(|_| false),
    }
}

#[tauri::command]
pub async fn youtube_search(query: String, youtube: State<'_, YoutubeApi>) -> AppResult<Vec<VideoItem>> {
    youtube.search(&query).await
}

#[tauri::command]
pub async fn youtube_popular(youtube: State<'_, YoutubeApi>) -> AppResult<Vec<VideoItem>> {
    youtube.popular().await
}

#[tauri::command]
pub fn youtube_search_external(app: AppHandle, query: String) -> AppResult<()> {
    surfaces::open_external(&app, media_url::youtube_search_url(&query).as_str())
}

/// Opens the Spotify desktop app, the quickest way to get an active device.
#[tauri::command]
/// Opens the Spotify app, or the web player when the app isn't installed. Both
/// show up as devices SIDEPLAY can play on. Returns which one was opened.
pub fn spotify_open_app(app: AppHandle) -> AppResult<&'static str> {
    // Without a handler, Windows offers to find an app instead of failing, so check first.
    let (target, opened) = if spotify_app_installed() { ("spotify:", "app") } else { ("https://open.spotify.com/", "web") };
    app.opener()
        .open_url(target, None::<&str>)
        .map(|_| opened)
        .map_err(|_| AppError::new("spotify_open_failed", "Couldn't open Spotify. Open it on any device instead."))
}

#[cfg(windows)]
fn spotify_app_installed() -> bool {
    use windows::core::{w, PCWSTR};
    use windows::Win32::System::Registry::{RegGetValueW, HKEY_CLASSES_ROOT, RRF_RT_REG_SZ};
    // SAFETY: only constant strings go in, and no output buffers are requested.
    unsafe { RegGetValueW(HKEY_CLASSES_ROOT, w!("spotify\\shell\\open\\command"), PCWSTR::null(), RRF_RT_REG_SZ, None, None, None) }.is_ok()
}

#[cfg(not(windows))]
fn spotify_app_installed() -> bool {
    true
}
