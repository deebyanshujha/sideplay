//! Child webviews that hold the official players. Each one is separate from the
//! privileged shell and holds no capability, so its third-party scripts can't
//! reach app commands.
//!
//! A player webview is created once and then only moved, resized, shown or hidden.
//! It isn't recreated on resize, layout change, hide or minimize, which is what keeps
//! playback continuous. It's closed only when the user closes the player.

pub mod protocol;

use crate::error::{AppError, AppResult};
use crate::persistence::SettingsStore;
use crate::services::media_url::{self, ParsedMedia};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::Mutex;
use tauri::utils::config::BackgroundThrottlingPolicy;
use tauri::webview::{NewWindowResponse, WebviewBuilder};
use tauri::{AppHandle, LogicalPosition, LogicalSize, Manager, Rect, Url, Webview, WebviewUrl};
use tauri_plugin_opener::OpenerExt;

pub const YOUTUBE_LABEL: &str = "media-youtube";
pub const SPOTIFY_LABEL: &str = "media-spotify";
pub const DEVICE_LABEL: &str = "media-spotify-device";

/// Must match `additionalBrowserArgs` in tauri.conf.json: WebView2 requires every
/// webview in the app to share one set of browser arguments.
pub const BROWSER_ARGS: &str = "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection --autoplay-policy=no-user-gesture-required";

const DEVICE_USER_AGENT: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.0.0 Safari/537.36";

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Hash)]
#[serde(rename_all = "camelCase")]
pub enum MediaKind {
    Youtube,
    Spotify,
    /// Spotify's Web Playback SDK: SIDEPLAY's own Spotify device. It has no visible
    /// player and is managed only from here, so the shell can't name it.
    #[serde(skip_deserializing)]
    SpotifyDevice,
}

impl MediaKind {
    pub fn label(self) -> &'static str {
        match self {
            MediaKind::Youtube => YOUTUBE_LABEL,
            MediaKind::Spotify => SPOTIFY_LABEL,
            MediaKind::SpotifyDevice => DEVICE_LABEL,
        }
    }

    pub fn from_label(label: &str) -> Option<Self> {
        match label {
            YOUTUBE_LABEL => Some(MediaKind::Youtube),
            SPOTIFY_LABEL => Some(MediaKind::Spotify),
            DEVICE_LABEL => Some(MediaKind::SpotifyDevice),
            _ => None,
        }
    }

    fn slug(self) -> &'static str {
        match self {
            MediaKind::Youtube => "youtube",
            MediaKind::Spotify => "spotify",
            MediaKind::SpotifyDevice => "device",
        }
    }
}

/// A position inside the window, in logical pixels.
#[derive(Debug, Clone, Copy, Deserialize, PartialEq)]
pub struct Bounds {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

impl Bounds {
    fn rect(self) -> Rect {
        Rect {
            position: LogicalPosition::new(self.x, self.y).into(),
            size: LogicalSize::new(self.width.max(1.0), self.height.max(1.0)).into(),
        }
    }
}

#[derive(Debug, Clone, Deserialize, PartialEq)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum MediaCommand {
    Load { url: String, autoplay: bool },
    Play,
    Pause,
    Toggle,
    Seek { seconds: f64 },
    Volume { percent: u8 },
    Next,
    Previous,
    Suspend,
    Resume,
}

/// Validates a command and renders what the player page receives. URLs never
/// reach the page: only IDs that passed the parser do.
fn render_command(kind: MediaKind, command: &MediaCommand) -> AppResult<Value> {
    if kind == MediaKind::SpotifyDevice && matches!(command, MediaCommand::Load { .. } | MediaCommand::Suspend | MediaCommand::Resume) {
        // Only transport goes to the device; what it plays is chosen through the Web API.
        return Err(AppError::new("invalid_command", "That player doesn't take that command."));
    }
    Ok(match command {
        MediaCommand::Load { url, autoplay } => match kind {
            MediaKind::Youtube => {
                let ParsedMedia::Youtube { video_id, playlist_id, start_seconds, .. } = media_url::parse_youtube(url)? else {
                    unreachable!("parse_youtube only returns Youtube")
                };
                json!({ "type": "load", "videoId": video_id, "playlistId": playlist_id, "start": start_seconds, "autoplay": autoplay })
            }
            MediaKind::Spotify => {
                let ParsedMedia::Spotify { uri, .. } = media_url::parse_spotify(url)? else {
                    unreachable!("parse_spotify only returns Spotify")
                };
                json!({ "type": "load", "uri": uri, "autoplay": autoplay })
            }
            MediaKind::SpotifyDevice => unreachable!("rejected above"),
        },
        MediaCommand::Play => json!({ "type": "play" }),
        MediaCommand::Pause => json!({ "type": "pause" }),
        MediaCommand::Toggle => json!({ "type": "toggle" }),
        MediaCommand::Seek { seconds } => json!({ "type": "seek", "seconds": seconds.max(0.0) }),
        MediaCommand::Volume { percent } => json!({ "type": "volume", "percent": (*percent).min(100) }),
        MediaCommand::Next => json!({ "type": "next" }),
        MediaCommand::Previous => json!({ "type": "previous" }),
        MediaCommand::Suspend => json!({ "type": "suspend" }),
        MediaCommand::Resume => json!({ "type": "resume" }),
    })
}

#[derive(Default)]
pub struct SurfaceManager {
    /// Commands sent before the page finished loading, per surface. `None` once ready.
    pending: Mutex<HashMap<MediaKind, Option<Vec<Value>>>>,
}

impl SurfaceManager {
    fn deliver(&self, app: &AppHandle, kind: MediaKind, rendered: Value) -> AppResult<()> {
        let mut pending = self.pending.lock().unwrap();
        match pending.get_mut(&kind) {
            Some(Some(queue)) => queue.push(rendered),
            Some(None) => {
                if let Some(webview) = app.get_webview(kind.label()) {
                    eval_command(&webview, &rendered)?;
                }
            }
            None => return Err(AppError::new("surface_closed", "That player isn't open.")),
        }
        Ok(())
    }

    pub fn page_ready(&self, app: &AppHandle, kind: MediaKind) {
        let queued = self.pending.lock().unwrap().insert(kind, None).flatten();
        if let (Some(queued), Some(webview)) = (queued, app.get_webview(kind.label())) {
            for command in queued {
                let _ = eval_command(&webview, &command);
            }
        }
    }
}

fn eval_command(webview: &Webview, rendered: &Value) -> AppResult<()> {
    webview.eval(format!("window.__sideplay&&window.__sideplay.command({rendered})"))?;
    Ok(())
}

fn main_window(app: &AppHandle) -> AppResult<tauri::Window> {
    app.get_window("main").ok_or_else(|| AppError::new("native", "The main window is unavailable."))
}

fn open_externally(app: &AppHandle, url: &Url) {
    if media_url::is_external_safe(url) {
        if let Err(e) = app.opener().open_url(url.as_str(), None::<&str>) {
            log::warn!("could not open the default browser: {e}");
        }
    }
}

pub fn open_external(app: &AppHandle, raw: &str) -> AppResult<()> {
    let url = Url::parse(raw).map_err(|_| AppError::new("invalid_url", "That link isn't valid."))?;
    if !media_url::is_external_safe(&url) {
        return Err(AppError::new("invalid_url", "Only web links can be opened."));
    }
    app.opener()
        .open_url(url.as_str(), None::<&str>)
        .map_err(|e| AppError::new("native", format!("Couldn't open the browser: {e}")))
}

/// Shows a player, creating its webview on first use. Later calls only move it.
pub fn show_media(app: &AppHandle, kind: MediaKind, bounds: Bounds) -> AppResult<()> {
    if let Some(webview) = app.get_webview(kind.label()) {
        webview.set_bounds(bounds.rect())?;
        webview.show()?;
        return Ok(());
    }
    create_player(app, kind, bounds)?;
    Ok(())
}

/// Starts SIDEPLAY's own Spotify device: the player page with the Web Playback SDK.
/// Spotify's player won't start audio in a hidden page, so the webview stays
/// "shown" as a single transparent pixel in the corner, which nobody can see.
pub fn start_device(app: &AppHandle) -> AppResult<()> {
    if app.get_webview(DEVICE_LABEL).is_some() {
        return Ok(());
    }
    create_player(app, MediaKind::SpotifyDevice, Bounds { x: 0.0, y: 0.0, width: 1.0, height: 1.0 })?;
    Ok(())
}

/// Hands the device page a fresh access token. Only this webview ever receives one,
/// and only because the SDK has to present it to Spotify itself.
pub fn deliver_device_token(app: &AppHandle, token: Option<&str>) -> AppResult<()> {
    if let Some(webview) = app.get_webview(DEVICE_LABEL) {
        eval_command(&webview, &json!({ "type": "token", "token": token }))?;
    }
    Ok(())
}

fn create_player(app: &AppHandle, kind: MediaKind, bounds: Bounds) -> AppResult<Webview> {
    app.state::<SurfaceManager>().pending.lock().unwrap().insert(kind, Some(Vec::new()));
    let url: Url = format!("https://media.localhost/player.html?kind={}", kind.slug())
        .parse()
        .expect("static URL parses");
    let popup_app = app.clone();
    let builder = WebviewBuilder::new(kind.label(), WebviewUrl::CustomProtocol(url))
        .use_https_scheme(true)
        .additional_browser_args(BROWSER_ARGS)
        // Without this, a hidden or minimized window would throttle the player.
        .background_throttling(BackgroundThrottlingPolicy::Disabled)
        .background_color(tauri::utils::config::Color(9, 9, 13, 255))
        .focused(false)
        // Third-party scripts may try to navigate the top frame. It stays on our page.
        .on_navigation(|url| url.host_str() == Some("media.localhost"))
        .on_new_window(move |url, _| {
            // "Watch on YouTube" and similar links belong in the user's browser. A
            // Spotify login popup stays here, so the session reaches the embed.
            if url.host_str().is_some_and(|h| h == "accounts.spotify.com") {
                return NewWindowResponse::Allow;
            }
            open_externally(&popup_app, &url);
            NewWindowResponse::Deny
        })
        .on_download(|_, _| false);
    let builder = match kind {
        // Spotify's player picks PlayReady when it sees Edge, and PlayReady never
        // starts in an embedded engine. As Chrome, it uses Widevine, which works here.
        MediaKind::SpotifyDevice => builder.user_agent(DEVICE_USER_AGENT).background_color(tauri::utils::config::Color(0, 0, 0, 0)),
        _ => builder,
    };
    Ok(main_window(app)?.add_child(
        builder,
        LogicalPosition::new(bounds.x, bounds.y),
        LogicalSize::new(bounds.width.max(1.0), bounds.height.max(1.0)),
    )?)
}

/// Takes the player off screen without touching playback.
pub fn hide_media(app: &AppHandle, kind: MediaKind) -> AppResult<()> {
    if let Some(webview) = app.get_webview(kind.label()) {
        webview.hide()?;
    }
    Ok(())
}

pub fn close_media(app: &AppHandle, kind: MediaKind) -> AppResult<()> {
    app.state::<SurfaceManager>().pending.lock().unwrap().remove(&kind);
    if let Some(webview) = app.get_webview(kind.label()) {
        webview.close()?;
    }
    Ok(())
}

pub fn media_command(app: &AppHandle, kind: MediaKind, command: &MediaCommand) -> AppResult<()> {
    let rendered = render_command(kind, command)?;
    app.state::<SurfaceManager>().deliver(app, kind, rendered)
}

/// Removes cookies and site data for all surfaces, which share one profile.
pub fn clear_web_data(app: &AppHandle) -> AppResult<()> {
    close_media(app, MediaKind::Youtube)?;
    close_media(app, MediaKind::Spotify)?;
    close_media(app, MediaKind::SpotifyDevice)?;
    let main = app
        .get_webview("main")
        .ok_or_else(|| AppError::new("native", "The main window is unavailable."))?;
    main.clear_all_browsing_data()?;
    Ok(())
}

/// Applies the optional "pause video when hidden" preference. Off by default, so
/// hiding normally changes nothing about playback.
fn pause_video(app: &AppHandle, pause: bool) {
    if !app.state::<SettingsStore>().get().prefs.pause_video_on_hide {
        return;
    }
    let command = if pause { MediaCommand::Suspend } else { MediaCommand::Resume };
    let _ = media_command(app, MediaKind::Youtube, &command);
}

pub fn on_window_hidden(app: &AppHandle) {
    pause_video(app, true);
}

pub fn on_window_shown(app: &AppHandle) {
    pause_video(app, false);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn load_renders_only_validated_ids() {
        let command = MediaCommand::Load { url: "https://youtu.be/dQw4w9WgXcQ?t=5".into(), autoplay: true };
        let rendered = render_command(MediaKind::Youtube, &command).unwrap();
        assert_eq!(rendered["videoId"], "dQw4w9WgXcQ");
        assert_eq!(rendered["start"], 5);
        assert!(!rendered.to_string().contains("youtu.be"));
    }

    #[test]
    fn load_rejects_mismatched_or_hostile_input() {
        let spotify = MediaCommand::Load { url: "https://open.spotify.com/track/4uLU6hMCjMI75M1A2tKUQC".into(), autoplay: false };
        assert!(render_command(MediaKind::Youtube, &spotify).is_err());
        let hostile = MediaCommand::Load { url: "');alert(1)//".into(), autoplay: false };
        assert!(render_command(MediaKind::Youtube, &hostile).is_err());
        assert!(render_command(MediaKind::Spotify, &hostile).is_err());
    }

    #[test]
    fn the_device_takes_only_transport_and_the_shell_cant_name_it() {
        assert_eq!(render_command(MediaKind::SpotifyDevice, &MediaCommand::Next).unwrap()["type"], "next");
        let load = MediaCommand::Load { url: "https://open.spotify.com/track/4uLU6hMCjMI75M1A2tKUQC".into(), autoplay: true };
        assert!(render_command(MediaKind::SpotifyDevice, &load).is_err());
        assert!(render_command(MediaKind::SpotifyDevice, &MediaCommand::Suspend).is_err());
        assert!(serde_json::from_str::<MediaKind>(r#""spotifyDevice""#).is_err());
        assert_eq!(MediaKind::from_label(DEVICE_LABEL), Some(MediaKind::SpotifyDevice));
    }

    #[test]
    fn numeric_commands_are_clamped() {
        assert_eq!(render_command(MediaKind::Youtube, &MediaCommand::Volume { percent: 250 }).unwrap()["percent"], 100);
        assert_eq!(render_command(MediaKind::Youtube, &MediaCommand::Seek { seconds: -4.0 }).unwrap()["seconds"], 0.0);
    }
}
