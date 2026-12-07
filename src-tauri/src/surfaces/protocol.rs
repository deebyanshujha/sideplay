//! The `media://` scheme that serves the player page and receives its events. This
//! channel replaces Tauri IPC for player pages, so third-party scripts can do no
//! more than send one of the fixed event shapes below.

use super::{MediaKind, SurfaceManager};
use crate::services::media_url;
use crate::services::spotify::SpotifyService;
use serde::{Deserialize, Serialize};
use std::borrow::Cow;
use tauri::http::{header, Method, Request, Response, StatusCode};
use tauri::{AppHandle, Emitter, Manager, UriSchemeContext};

const PLAYER_HTML: &str = include_str!("../../media/player.html");
const PLAYER_JS: &str = include_str!("../../media/player.js");
const PLAYER_CSS: &str = include_str!("../../media/player.css");
const MAX_EVENT_BYTES: usize = 2048;

/// `script-src` is limited to the official player API of each service.
const YOUTUBE_CSP: &str = "default-src 'none'; script-src 'self' https://www.youtube.com; frame-src https://www.youtube.com; connect-src 'self'; style-src 'self'; img-src 'none'; base-uri 'none'; form-action 'none'";
/// Spotify's iFrame API script calls eval, so its page must allow it. That is acceptable
/// only because this page holds no privileges; the shell's own CSP stays strict.
const SPOTIFY_CSP: &str = "default-src 'none'; script-src 'self' 'unsafe-eval' https://open.spotify.com https://*.spotifycdn.com; frame-src https://open.spotify.com; connect-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'none'; base-uri 'none'; form-action 'none'";
/// The Web Playback SDK loads from sdk.scdn.co and does its streaming inside its own
/// frame from there, so this page only needs to allow that script and that frame.
const DEVICE_CSP: &str = "default-src 'none'; script-src 'self' https://sdk.scdn.co; frame-src https://sdk.scdn.co; connect-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'none'; base-uri 'none'; form-action 'none'";

/// Why the device couldn't start or play, as the SDK reports it.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum DeviceProblem {
    /// The browser engine can't run the SDK (no DRM support, for example).
    Initialization,
    /// The token was refused: usually a login from before SIDEPLAY asked for streaming.
    Authentication,
    /// The account can't stream, which means it isn't Premium.
    Account,
    Playback,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum PlayerState {
    Unstarted,
    Ended,
    Playing,
    Paused,
    Buffering,
    Cued,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(tag = "type", rename_all = "camelCase", rename_all_fields = "camelCase", deny_unknown_fields)]
pub enum MediaEvent {
    PageReady,
    ApiReady,
    PlayerReady,
    Playback {
        state: PlayerState,
        position: f64,
        duration: f64,
        url: Option<String>,
        playlist_index: Option<i32>,
        playlist_length: Option<u32>,
        volume: Option<u8>,
        muted: Option<bool>,
    },
    Error {
        code: i32,
    },
    AutoplayBlocked,
    ScriptFailed,
    /// The device page wants an access token. Answered natively, never forwarded.
    TokenNeeded,
    DeviceReady {
        device_id: String,
    },
    DeviceLost,
    DeviceProblem {
        problem: DeviceProblem,
    },
    /// What the device is playing, as the SDK reports it the moment it changes.
    DeviceState {
        paused: bool,
        position_ms: f64,
        duration_ms: f64,
        uri: Option<String>,
        context_uri: Option<String>,
        title: String,
        artists: String,
        artwork: Option<String>,
        can_next: bool,
        can_previous: bool,
        shuffle: bool,
        /// 0 off, 1 the playlist or album, 2 the track.
        repeat: u8,
    },
    /// Playback moved elsewhere, or stopped.
    DeviceIdle,
}

impl MediaEvent {
    fn is_device_event(&self) -> bool {
        matches!(
            self,
            MediaEvent::TokenNeeded
                | MediaEvent::DeviceReady { .. }
                | MediaEvent::DeviceLost
                | MediaEvent::DeviceProblem { .. }
                | MediaEvent::DeviceState { .. }
                | MediaEvent::DeviceIdle
        )
    }
}

fn clean_text(text: &str) -> String {
    text.chars().filter(|c| !c.is_control()).take(200).collect()
}

/// Only Spotify track and episode URIs, and only artwork from Spotify's image host.
fn clean_device_state(event: MediaEvent) -> MediaEvent {
    let MediaEvent::DeviceState { paused, position_ms, duration_ms, uri, context_uri, title, artists, artwork, can_next, can_previous, shuffle, repeat } = event else {
        return event;
    };
    let finite = |v: f64| if v.is_finite() { v.clamp(0.0, 24.0 * 3600.0 * 1000.0) } else { 0.0 };
    let uri = uri.filter(|u| {
        let mut parts = u.split(':');
        parts.next() == Some("spotify")
            && matches!(parts.next(), Some("track" | "episode"))
            && parts.next().is_some_and(|id| !id.is_empty() && id.len() <= 40 && id.bytes().all(|b| b.is_ascii_alphanumeric()))
            && parts.next().is_none()
    });
    let context_uri = context_uri.filter(|uri| {
        let mut parts = uri.split(':');
        parts.next() == Some("spotify") && parts.clone().count() >= 2 && uri.len() <= 160
            && parts.all(|part| !part.is_empty() && part.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-'))
    });
    let artwork = artwork.filter(|a| a.starts_with("https://i.scdn.co/image/") && a.len() < 200 && !a.contains(['"', '\'', ' ', ')']));
    MediaEvent::DeviceState {
        paused,
        position_ms: finite(position_ms),
        duration_ms: finite(duration_ms),
        uri,
        context_uri,
        title: clean_text(&title),
        artists: clean_text(&artists),
        artwork,
        can_next,
        can_previous,
        shuffle,
        repeat: repeat.min(2),
    }
}

/// Spotify device ids are short alphanumeric strings.
fn valid_device_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 64 && id.bytes().all(|b| b.is_ascii_alphanumeric())
}

/// Page-reported values are untrusted. A URL is passed on only in canonical form,
/// and only if it parses as media of the right kind.
fn sanitize(kind: MediaKind, event: MediaEvent) -> MediaEvent {
    match event {
        MediaEvent::Playback { state, position, duration, url, playlist_index, playlist_length, volume, muted } => {
            let url = url.and_then(|u| {
                let parsed = match kind {
                    MediaKind::Youtube => media_url::parse_youtube(&u),
                    MediaKind::Spotify | MediaKind::SpotifyDevice => media_url::parse_spotify(&u),
                };
                parsed.ok().map(|media| match media {
                    media_url::ParsedMedia::Youtube { canonical_url, .. } | media_url::ParsedMedia::Spotify { canonical_url, .. } => canonical_url,
                })
            });
            let finite = |v: f64| if v.is_finite() { v.max(0.0) } else { 0.0 };
            MediaEvent::Playback {
                state,
                position: finite(position),
                duration: finite(duration),
                url,
                playlist_index,
                playlist_length,
                volume,
                muted,
            }
        }
        other => other,
    }
}

fn respond(kind: MediaKind, status: StatusCode, content_type: &str, body: &'static str) -> Response<Cow<'static, [u8]>> {
    let csp = match kind {
        MediaKind::Youtube => YOUTUBE_CSP,
        MediaKind::Spotify => SPOTIFY_CSP,
        MediaKind::SpotifyDevice => DEVICE_CSP,
    };
    Response::builder()
        .status(status)
        .header(header::CONTENT_TYPE, content_type)
        .header(header::CONTENT_SECURITY_POLICY, csp)
        // YouTube needs a Referer to identify the embedding client (error 153 without it).
        .header(header::REFERRER_POLICY, "strict-origin-when-cross-origin")
        .header(header::X_CONTENT_TYPE_OPTIONS, "nosniff")
        .body(Cow::Borrowed(body.as_bytes()))
        .expect("static response is valid")
}

fn handle_event(app: &AppHandle, kind: MediaKind, body: &[u8]) -> Response<Cow<'static, [u8]>> {
    if body.len() > MAX_EVENT_BYTES {
        return respond(kind, StatusCode::PAYLOAD_TOO_LARGE, "text/plain", "");
    }
    let Ok(event) = serde_json::from_slice::<MediaEvent>(body) else {
        return respond(kind, StatusCode::BAD_REQUEST, "text/plain", "");
    };
    let event = clean_device_state(sanitize(kind, event));
    if event == MediaEvent::PageReady {
        app.state::<SurfaceManager>().page_ready(app, kind);
    }
    // Device events only from the device page, and its events only on its own channel.
    let allowed = if kind == MediaKind::SpotifyDevice {
        event.is_device_event() || matches!(event, MediaEvent::PageReady | MediaEvent::ScriptFailed)
    } else {
        !event.is_device_event()
    };
    if !allowed {
        return respond(kind, StatusCode::BAD_REQUEST, "text/plain", "");
    }
    match event {
        MediaEvent::TokenNeeded => {
            let app = app.clone();
            tauri::async_runtime::spawn(async move {
                let token = app.state::<SpotifyService>().access_token(false, None).await;
                // A refusal is delivered too, so the page reports it instead of waiting.
                let _ = super::deliver_device_token(&app, token.as_deref().ok());
            });
        }
        MediaEvent::DeviceReady { ref device_id } if !valid_device_id(device_id) => {
            return respond(kind, StatusCode::BAD_REQUEST, "text/plain", "");
        }
        _ if kind == MediaKind::SpotifyDevice => {
            let _ = app.emit_to("main", "spotify://device", &event);
        }
        _ => {
            let _ = app.emit_to("main", "media://event", serde_json::json!({ "kind": kind, "event": event }));
        }
    }
    respond(kind, StatusCode::NO_CONTENT, "text/plain", "")
}

pub fn handle<R: tauri::Runtime>(ctx: UriSchemeContext<'_, R>, request: Request<Vec<u8>>, app: AppHandle) -> Response<Cow<'static, [u8]>> {
    // Only player webviews get answers, so a page in the browser surface can't
    // inject events by calling this origin.
    let Some(kind) = MediaKind::from_label(ctx.webview_label()) else {
        return respond(MediaKind::Youtube, StatusCode::FORBIDDEN, "text/plain", "");
    };
    match (request.method(), request.uri().path()) {
        (&Method::GET, "/player.html") => respond(kind, StatusCode::OK, "text/html; charset=utf-8", PLAYER_HTML),
        (&Method::GET, "/player.js") => respond(kind, StatusCode::OK, "text/javascript; charset=utf-8", PLAYER_JS),
        (&Method::GET, "/player.css") => respond(kind, StatusCode::OK, "text/css; charset=utf-8", PLAYER_CSS),
        (&Method::POST, "/event") => handle_event(&app, kind, request.body()),
        _ => respond(kind, StatusCode::NOT_FOUND, "text/plain", ""),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn events_parse_from_the_page_format() {
        let e: MediaEvent = serde_json::from_str(
            r#"{"type":"playback","state":"playing","position":1.5,"duration":10,"url":null,"playlistIndex":null,"playlistLength":null,"volume":50,"muted":false}"#,
        )
        .unwrap();
        assert!(matches!(e, MediaEvent::Playback { state: PlayerState::Playing, .. }));
    }

    #[test]
    fn unknown_events_and_fields_are_rejected() {
        assert!(serde_json::from_str::<MediaEvent>(r#"{"type":"invokeSomething"}"#).is_err());
        assert!(serde_json::from_str::<MediaEvent>(r#"{"type":"error","code":1,"extra":"x"}"#).is_err());
    }

    fn playback(url: &str, position: f64) -> MediaEvent {
        MediaEvent::Playback {
            state: PlayerState::Playing,
            position,
            duration: 1.0,
            url: Some(url.to_string()),
            playlist_index: None,
            playlist_length: None,
            volume: None,
            muted: None,
        }
    }

    #[test]
    fn page_urls_are_canonicalized_or_dropped() {
        let MediaEvent::Playback { url, .. } = sanitize(MediaKind::Youtube, playback("https://www.youtube.com/watch?t=3&v=dQw4w9WgXcQ", 1.0)) else { panic!() };
        assert_eq!(url.as_deref(), Some("https://www.youtube.com/watch?v=dQw4w9WgXcQ"));
        let MediaEvent::Playback { url, .. } = sanitize(MediaKind::Youtube, playback("https://evil.example/", 1.0)) else { panic!() };
        assert_eq!(url, None);
    }

    #[test]
    fn device_events_parse_and_ids_are_checked() {
        let e: MediaEvent = serde_json::from_str(r#"{"type":"deviceReady","deviceId":"abc123"}"#).unwrap();
        assert!(e.is_device_event());
        let e: MediaEvent = serde_json::from_str(r#"{"type":"deviceProblem","problem":"account"}"#).unwrap();
        assert_eq!(e, MediaEvent::DeviceProblem { problem: DeviceProblem::Account });
        let e: MediaEvent = serde_json::from_str(r#"{"type":"deviceState","paused":false,"positionMs":10,"durationMs":1000,"uri":"spotify:track:abc","contextUri":"spotify:album:abc","title":"Song","artists":"Artist","artwork":null,"canNext":true,"canPrevious":false,"shuffle":false,"repeat":0}"#).unwrap();
        assert!(matches!(clean_device_state(e), MediaEvent::DeviceState { context_uri: Some(uri), can_next: true, .. } if uri == "spotify:album:abc"));
        assert!(!MediaEvent::PageReady.is_device_event());
        assert!(valid_device_id("0d1841b0976bae2a3a310dd74c0f3df354899bc8"));
        assert!(!valid_device_id("x');alert(1)//"));
        assert!(!valid_device_id(""));
    }

    fn state(uri: &str, artwork: &str, title: &str) -> MediaEvent {
        MediaEvent::DeviceState {
            paused: false,
            position_ms: f64::NAN,
            duration_ms: 1000.0,
            uri: Some(uri.into()),
            context_uri: Some("spotify:album:abc".into()),
            title: title.into(),
            artists: "A".into(),
            artwork: Some(artwork.into()),
            can_next: true,
            can_previous: true,
            shuffle: false,
            repeat: 9,
        }
    }

    #[test]
    fn device_state_keeps_only_spotify_values() {
        let MediaEvent::DeviceState { uri, context_uri, artwork, position_ms, repeat, title, .. } =
            clean_device_state(state("spotify:track:7hVpRzuzlOGZVRTNpfHAze", "https://i.scdn.co/image/ab67616d00001e02abc", "Song\u{0}"))
        else {
            panic!()
        };
        assert_eq!(uri.as_deref(), Some("spotify:track:7hVpRzuzlOGZVRTNpfHAze"));
        assert_eq!(context_uri.as_deref(), Some("spotify:album:abc"));
        assert!(artwork.is_some());
        assert_eq!((position_ms, repeat, title.as_str()), (0.0, 2, "Song"));
        let MediaEvent::DeviceState { uri, artwork, .. } = clean_device_state(state("javascript:alert(1)", "https://evil.example/x.png", "x")) else { panic!() };
        assert_eq!((uri, artwork), (None, None));
        let MediaEvent::DeviceState { uri, .. } = clean_device_state(state("spotify:track:abc:extra", "", "x")) else { panic!() };
        assert_eq!(uri, None);
    }

    #[test]
    fn bad_numbers_are_neutralized() {
        let MediaEvent::Playback { position, .. } = sanitize(MediaKind::Youtube, playback("x", f64::NAN)) else { panic!() };
        assert_eq!(position, 0.0);
    }
}
