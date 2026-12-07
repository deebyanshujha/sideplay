//! Web API calls with every failure mapped to a specific, explainable error.
//! Controls report success only when Spotify itself returned success.

use super::oauth::network_error;
use super::SpotifyService;
use crate::error::{AppError, AppResult};
use reqwest::Method;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Device {
    pub id: Option<String>,
    pub name: String,
    pub kind: String,
    pub is_active: bool,
    pub volume_percent: Option<u8>,
    pub supports_volume: bool,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Playback {
    pub is_playing: bool,
    pub progress_ms: u64,
    pub duration_ms: u64,
    pub title: String,
    pub subtitle: String,
    pub uri: Option<String>,
    pub context_uri: Option<String>,
    pub artwork: Option<String>,
    pub device: Option<Device>,
    pub can_seek: bool,
    pub can_next: bool,
    pub can_previous: bool,
    pub can_toggle: bool,
    pub shuffle: bool,
    pub repeat: Repeat,
    pub can_shuffle: bool,
    pub can_repeat: bool,
}

/// Spotify's repeat modes: play once in order, loop the playlist or album, or loop the track.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum Repeat {
    Off,
    Context,
    Track,
}

impl Repeat {
    fn as_str(self) -> &'static str {
        match self {
            Repeat::Off => "off",
            Repeat::Context => "context",
            Repeat::Track => "track",
        }
    }
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Item {
    pub uri: String,
    pub kind: String,
    pub name: String,
    pub subtitle: String,
    pub artwork: Option<String>,
}

#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SearchKind {
    Album,
    Track,
}

impl SearchKind {
    fn names(self) -> (&'static str, &'static str) {
        match self {
            Self::Album => ("album", "albums"),
            Self::Track => ("track", "tracks"),
        }
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Track {
    #[serde(flatten)]
    item: Item,
    duration_ms: u64,
    disc_number: u64,
    track_number: u64,
    playable: bool,
    position: u32,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Page<T> {
    pub items: Vec<T>,
    next_offset: Option<u32>,
}

#[derive(Debug, Clone, Deserialize, PartialEq)]
#[serde(tag = "action", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum Control {
    Play,
    Pause,
    Next,
    Previous,
    Seek { position_ms: u64 },
    Volume { percent: u8 },
    Shuffle { on: bool },
    Repeat { mode: Repeat },
}

/// Turns an API failure into a specific error. Spotify is inconsistent here:
/// some 403s are JSON with a reason, others are plain text.
fn api_error(status: u16, retry_after: Option<u64>, body: &str) -> AppError {
    let parsed: Option<Value> = serde_json::from_str(body).ok();
    let error = parsed.as_ref().and_then(|p| p.get("error"));
    let reason = error.and_then(|e| e.get("reason")).and_then(Value::as_str).unwrap_or("");
    let message = error.and_then(|e| e.get("message")).and_then(Value::as_str).unwrap_or(body).trim().to_string();
    let lowered = message.to_lowercase();
    match status {
        401 => AppError::new("spotify_unauthorized", "Spotify rejected the login. Please reconnect."),
        403 if reason == "PREMIUM_REQUIRED" || lowered.contains("premium") => AppError::new(
            "spotify_premium_required",
            "Spotify only allows playback control with a Premium account. Embedded mode still works.",
        ),
        403 if lowered.contains("not registered") || lowered.contains("allowlist") => AppError::new(
            "spotify_not_allowlisted",
            "This Spotify account isn't on the app's allowlist. Add it under User Management in the Spotify developer dashboard.",
        ),
        403 if lowered.contains("scope") => AppError::new(
            "spotify_missing_scope",
            "Reconnect Spotify to grant access to your saved albums and liked songs.",
        ),
        403 if reason == "UNKNOWN" || reason.is_empty() => AppError::new(
            "spotify_forbidden",
            if message.is_empty() { "Spotify refused this action.".to_string() } else { format!("Spotify refused this action: {message}") },
        ),
        403 => AppError::new("spotify_restricted", restriction_text(reason)),
        404 if reason == "NO_ACTIVE_DEVICE" || lowered.contains("no active device") => AppError::new(
            "spotify_no_device",
            "No active Spotify device. Open Spotify on a device, or choose one here.",
        ),
        // Spotify forgets a Web Playback device that sat idle (or across sleep) without
        // the SDK noticing, then answers commands for it with this.
        404 if lowered.contains("device not found") => AppError::new(
            "spotify_device_gone",
            "Spotify lost track of the player. Reconnecting it…",
        ),
        404 => AppError::new("spotify_not_found", "Spotify couldn't find that item."),
        429 if reason == "QUOTA_EXCEEDED" => AppError {
            code: "spotify_quota".into(),
            message: "This developer account has used up its Spotify API quota. Embedded mode still works.".into(),
            retry_after,
        },
        429 => AppError {
            code: "spotify_rate_limited".into(),
            message: "Spotify is rate limiting requests. SIDEPLAY will retry shortly.".into(),
            retry_after,
        },
        500..=599 => AppError::new("spotify_unavailable", "Spotify's service is having trouble. Try again shortly."),
        _ => AppError::new("spotify_api", format!("Spotify returned an error ({status}).")),
    }
}

fn restriction_text(reason: &str) -> String {
    match reason {
        "NO_PREV_TRACK" => "There's no previous track.".to_string(),
        "NO_NEXT_TRACK" => "There's no next track.".to_string(),
        "ALREADY_PAUSED" => "Playback is already paused.".to_string(),
        "ALREADY_PLAYING" => "Playback is already running.".to_string(),
        "NOT_PAUSED" => "Playback isn't paused.".to_string(),
        "NOT_PLAYING_LOCALLY" | "NOT_PLAYING_TRACK" | "NOT_PLAYING_CONTEXT" => "That isn't possible with what's playing now.".to_string(),
        "DEVICE_NOT_CONTROLLABLE" | "VOLUME_CONTROL_DISALLOW" => "This device doesn't allow that control.".to_string(),
        "ENDLESS_CONTEXT" | "CONTEXT_DISALLOW" | "UNKNOWN_FEATURE" => "That isn't allowed for what's playing now.".to_string(),
        other => format!("Spotify refused this action ({other})."),
    }
}

fn text(value: &Value, key: &str) -> String {
    value.get(key).and_then(Value::as_str).unwrap_or("").to_string()
}

/// Images are ordered largest first. Picking a small one saves bandwidth, since the
/// UI never shows artwork at full size.
fn artwork(images: Option<&Value>) -> Option<String> {
    let list = images?.as_array()?;
    let chosen = list
        .iter()
        .rev()
        .find(|i| i.get("width").and_then(Value::as_u64).unwrap_or(0) >= 200)
        .or_else(|| list.first())?;
    chosen.get("url")?.as_str().map(str::to_string)
}

fn join_artists(item: &Value) -> String {
    item.get("artists")
        .and_then(Value::as_array)
        .map(|artists| artists.iter().map(|a| text(a, "name")).collect::<Vec<_>>().join(", "))
        .unwrap_or_default()
}

fn parse_device(value: &Value) -> Device {
    Device {
        id: value.get("id").and_then(Value::as_str).map(str::to_string),
        name: text(value, "name"),
        kind: text(value, "type"),
        is_active: value.get("is_active").and_then(Value::as_bool).unwrap_or(false),
        volume_percent: value.get("volume_percent").and_then(Value::as_u64).map(|v| v.min(100) as u8),
        supports_volume: value.get("supports_volume").and_then(Value::as_bool).unwrap_or(false),
    }
}

pub fn parse_playback(value: &Value) -> Playback {
    let item = value.get("item").filter(|i| !i.is_null());
    let (title, subtitle, art) = match item {
        Some(item) if item.get("show").is_some() => (
            text(item, "name"),
            item.get("show").map(|s| text(s, "name")).unwrap_or_default(),
            artwork(item.get("images")),
        ),
        Some(item) => (
            text(item, "name"),
            join_artists(item),
            artwork(item.get("album").and_then(|a| a.get("images"))),
        ),
        // Ads and some podcasts come back with no item. Say so, not a stale track.
        None => (String::new(), String::new(), None),
    };
    let disallowed = |name: &str| {
        value
            .get("actions")
            .and_then(|a| a.get("disallows"))
            .and_then(|d| d.get(name))
            .and_then(Value::as_bool)
            .unwrap_or(false)
    };
    Playback {
        is_playing: value.get("is_playing").and_then(Value::as_bool).unwrap_or(false),
        progress_ms: value.get("progress_ms").and_then(Value::as_u64).unwrap_or(0),
        duration_ms: item.and_then(|i| i.get("duration_ms")).and_then(Value::as_u64).unwrap_or(0),
        title,
        subtitle,
        uri: item.and_then(|i| i.get("uri")).and_then(Value::as_str).map(str::to_string),
        context_uri: value.get("context").and_then(|c| c.get("uri")).and_then(Value::as_str).map(str::to_string),
        artwork: art,
        device: value.get("device").filter(|d| !d.is_null()).map(parse_device),
        can_seek: !disallowed("seeking"),
        can_next: !disallowed("skipping_next"),
        can_previous: !disallowed("skipping_prev"),
        can_toggle: !(disallowed("pausing") && disallowed("resuming")),
        shuffle: value.get("shuffle_state").and_then(Value::as_bool).unwrap_or(false),
        repeat: match value.get("repeat_state").and_then(Value::as_str) {
            Some("context") => Repeat::Context,
            Some("track") => Repeat::Track,
            _ => Repeat::Off,
        },
        can_shuffle: !disallowed("toggling_shuffle"),
        can_repeat: !(disallowed("toggling_repeat_context") && disallowed("toggling_repeat_track")),
    }
}

fn parse_item(value: &Value, kind: &str) -> Option<Item> {
    let uri = value.get("uri")?.as_str()?.to_string();
    let (subtitle, art) = match kind {
        "track" => (join_artists(value), artwork(value.get("album").and_then(|a| a.get("images")))),
        "album" => (join_artists(value), artwork(value.get("images"))),
        _ => (
            value.get("owner").map(|o| text(o, "display_name")).unwrap_or_default(),
            artwork(value.get("images")),
        ),
    };
    Some(Item {
        uri,
        kind: kind.to_string(),
        name: text(value, "name"),
        subtitle,
        artwork: art,
    })
}

/// Playlist listings can contain null entries, which are skipped.
fn parse_items(page: Option<&Value>, kind: &str) -> Vec<Item> {
    page.and_then(|p| p.get("items"))
        .and_then(Value::as_array)
        .map(|items| items.iter().filter_map(|i| parse_item(i, kind)).collect())
        .unwrap_or_default()
}

fn normalized_search(value: &str) -> String {
    value
        .to_lowercase()
        .split(|c: char| c.is_whitespace() || c.is_ascii_punctuation())
        .filter(|word| !word.is_empty())
        .collect::<Vec<_>>()
        .join(" ")
}

fn album_rank(value: &Value, item: &Item, query: &str) -> (u8, u8) {
    let title = normalized_search(&item.name);
    let artist = normalized_search(&item.subtitle);
    let combined = format!("{title} {artist}");
    let words: Vec<_> = combined.split_whitespace().collect();
    let relevance = if title == query {
        5
    } else if !title.is_empty() && query.contains(title.as_str()) &&
        query.split_whitespace().all(|word| words.contains(&word)) {
        4
    } else if title.starts_with(&format!("{query} ")) {
        3
    } else if artist == query || query.split_whitespace().all(|word| words.contains(&word)) {
        2
    } else if title.contains(query) {
        1
    } else {
        0
    };
    let release = match value.get("album_type").and_then(Value::as_str) {
        Some("album") => 2,
        Some("single") | None => 1,
        _ => 0,
    };
    (relevance, release)
}

fn next_page_offset(page: &Value, offset: u32, count: usize) -> Option<u32> {
    if count == 0 || page.get("next").and_then(Value::as_str).is_none() {
        return None;
    }
    offset.checked_add(count as u32)
}

fn parse_track_page(page: &Value, offset: u32, saved: bool) -> Page<Track> {
    let mut items = Vec::new();
    let mut next_offset = None;
    if let Some(entries) = page.get("items").and_then(Value::as_array) {
        for (index, entry) in entries.iter().enumerate() {
            let value = if saved { entry.get("track").unwrap_or(&Value::Null) } else { entry };
            let Some(item) = parse_item(value, "track") else { continue };
            let number = |key| value.get(key).and_then(Value::as_u64).unwrap_or_default();
            let playable = item.uri.starts_with("spotify:track:")
                && value.get("is_playable").and_then(Value::as_bool) != Some(false)
                && value.pointer("/restrictions/reason").is_none();
            items.push(Track {
                item,
                duration_ms: number("duration_ms"),
                disc_number: number("disc_number"),
                track_number: number("track_number"),
                playable,
                position: offset.saturating_add(index as u32),
            });
        }
        next_offset = next_page_offset(page, offset, entries.len());
    }
    Page { items, next_offset }
}

/// The name SIDEPLAY's own device registers with Spotify.
pub const OWN_DEVICE_NAME: &str = "SIDEPLAY";

/// Where to play when no device is active: SIDEPLAY itself, then an open but idle
/// Spotify on a computer, since that's most likely this PC, then any other device.
pub fn fallback_device(devices: &[Device]) -> Option<&str> {
    let usable = || devices.iter().filter(|d| d.id.is_some());
    usable()
        .find(|d| d.name == OWN_DEVICE_NAME)
        .or_else(|| usable().find(|d| d.kind.eq_ignore_ascii_case("computer")))
        .or_else(|| usable().next())
        .and_then(|d| d.id.as_deref())
}

impl SpotifyService {
    async fn send(&self, method: Method, path: &str, query: &[(&str, String)], body: Option<Value>) -> AppResult<Option<Value>> {
        let mut token = self.access_token(false, None).await?;
        // At most one retry, in case a token was revoked before its expiry.
        for attempt in 0..2 {
            let mut request = self
                .http
                .request(method.clone(), format!("{}{path}", self.endpoints.api))
                .bearer_auth(&token)
                .query(query);
            request = match &body {
                Some(body) => request.json(body),
                // Spotify's PUT and POST endpoints expect a length even with no body.
                None if method != Method::GET => request.header(reqwest::header::CONTENT_LENGTH, "0"),
                None => request,
            };
            let response = request.send().await.map_err(|e| network_error(&e))?;
            let status = response.status().as_u16();
            let retry_after = response
                .headers()
                .get(reqwest::header::RETRY_AFTER)
                .and_then(|v| v.to_str().ok())
                .and_then(|v| v.parse().ok());
            let text = response.text().await.map_err(|e| network_error(&e))?;
            if status == 401 && attempt == 0 {
                token = self.access_token(true, Some(&token)).await?;
                continue;
            }
            if !(200..300).contains(&status) {
                return Err(api_error(status, retry_after, &text));
            }
            // Control endpoints often answer 200 with an empty or non-JSON body.
            return Ok(serde_json::from_str(&text).ok());
        }
        unreachable!("the second attempt always returns")
    }

    pub async fn refresh_profile(&self) -> AppResult<()> {
        if let Some(profile) = self.send(Method::GET, "/me", &[], None).await? {
            let name = text(&profile, "display_name");
            self.set_display_name(Some(if name.is_empty() { text(&profile, "id") } else { name }));
        }
        Ok(())
    }

    /// `None` means Spotify has no current playback session (a 204 response).
    pub async fn playback(&self) -> AppResult<Option<Playback>> {
        if self.display_name().is_none() {
            let _ = self.refresh_profile().await;
        }
        let query = [("additional_types", "track,episode".to_string())];
        Ok(self.send(Method::GET, "/me/player", &query, None).await?.as_ref().map(parse_playback))
    }

    pub async fn control(&self, control: Control) -> AppResult<()> {
        let (method, path, query): (Method, &str, Vec<(&str, String)>) = match control {
            Control::Play => (Method::PUT, "/me/player/play", vec![]),
            Control::Pause => (Method::PUT, "/me/player/pause", vec![]),
            Control::Next => (Method::POST, "/me/player/next", vec![]),
            Control::Previous => (Method::POST, "/me/player/previous", vec![]),
            Control::Seek { position_ms } => (Method::PUT, "/me/player/seek", vec![("position_ms", position_ms.to_string())]),
            Control::Volume { percent } => (Method::PUT, "/me/player/volume", vec![("volume_percent", percent.min(100).to_string())]),
            Control::Shuffle { on } => (Method::PUT, "/me/player/shuffle", vec![("state", on.to_string())]),
            Control::Repeat { mode } => (Method::PUT, "/me/player/repeat", vec![("state", mode.as_str().to_string())]),
        };
        match self.send(method, path, &query, None).await {
            // Resuming with nothing active: wake an idle device and play there.
            Err(e) if e.code == "spotify_no_device" && matches!(control, Control::Play) => match self.fallback().await? {
                Some(id) => self.transfer(&id, true).await,
                None => Err(e),
            },
            other => other.map(|_| ()),
        }
    }

    async fn fallback(&self) -> AppResult<Option<String>> {
        Ok(fallback_device(&self.devices().await?).map(str::to_string))
    }

    pub async fn devices(&self) -> AppResult<Vec<Device>> {
        let value = self.send(Method::GET, "/me/player/devices", &[], None).await?;
        Ok(value
            .as_ref()
            .and_then(|v| v.get("devices"))
            .and_then(Value::as_array)
            .map(|d| d.iter().map(parse_device).collect())
            .unwrap_or_default())
    }

    pub async fn transfer(&self, device_id: &str, play: bool) -> AppResult<()> {
        let body = json!({ "device_ids": [device_id], "play": play });
        self.send(Method::PUT, "/me/player", &[], Some(body)).await.map(|_| ())
    }

    /// Starts a track or a context (album or playlist) on the given device, otherwise
    /// on the active one, or on an idle one when none is active.
    pub async fn play_uri(&self, uri: &str, device_id: Option<&str>, offset: Option<u32>) -> AppResult<()> {
        let body = if uri.starts_with("spotify:track:") || uri.starts_with("spotify:episode:") {
            json!({ "uris": [uri] })
        } else if let Some(position) = offset {
            json!({ "context_uri": uri, "offset": { "position": position } })
        } else {
            json!({ "context_uri": uri })
        };
        if let Some(id) = device_id {
            return self.send(Method::PUT, "/me/player/play", &[("device_id", id.to_string())], Some(body)).await.map(|_| ());
        }
        match self.send(Method::PUT, "/me/player/play", &[], Some(body.clone())).await {
            Err(e) if e.code == "spotify_no_device" => {
                let Some(id) = self.fallback().await? else { return Err(e) };
                self.send(Method::PUT, "/me/player/play", &[("device_id", id)], Some(body)).await.map(|_| ())
            }
            other => other.map(|_| ()),
        }
    }

    /// Development-mode apps get at most 10 results per type, so that's what we ask for.
    pub async fn search(&self, query: &str, kind: SearchKind) -> AppResult<Vec<Item>> {
        let (name, field) = kind.names();
        let params = [
            ("q", query.to_string()),
            ("type", name.to_string()),
            ("limit", "10".to_string()),
        ];
        let value = self.send(Method::GET, "/search", &params, None).await?.unwrap_or(Value::Null);
        let page = value.get(field);
        let terms = normalized_search(query);
        if !matches!(kind, SearchKind::Album) || terms.is_empty() {
            return Ok(parse_items(page, name));
        }
        let Some(entries) = page.and_then(|p| p.get("items")).and_then(Value::as_array) else {
            return Ok(Vec::new());
        };
        let mut ranked: Vec<_> = entries.iter().filter_map(|value| {
            let item = parse_item(value, name)?;
            Some((album_rank(value, &item, &terms), item))
        }).collect();
        ranked.sort_by_key(|(rank, _)| std::cmp::Reverse(*rank));
        Ok(ranked.into_iter().map(|(_, item)| item).collect())
    }

    pub async fn album_tracks(&self, id: &str) -> AppResult<Vec<Track>> {
        let path = format!("/albums/{id}/tracks");
        let mut tracks = Vec::new();
        let mut offset = 0;
        loop {
            let page = self.track_page(&path, offset, false).await?;
            tracks.extend(page.items);
            let Some(next) = page.next_offset else { return Ok(tracks) };
            offset = next;
        }
    }

    pub async fn liked_tracks(&self, offset: u32) -> AppResult<Page<Track>> {
        self.track_page("/me/tracks", offset, true).await
    }

    pub async fn tracks_liked(&self, uris: &[String]) -> AppResult<Vec<bool>> {
        let value = self.send(Method::GET, "/me/library/contains", &[("uris", uris.join(","))], None).await?;
        value.and_then(|value| serde_json::from_value::<Vec<bool>>(value).ok())
            .filter(|saved| saved.len() == uris.len())
            .ok_or_else(|| AppError::new("spotify_api", "Spotify returned an unreadable list of liked songs."))
    }

    pub async fn set_track_liked(&self, uri: String, liked: bool) -> AppResult<()> {
        let method = if liked { Method::PUT } else { Method::DELETE };
        self.send(method, "/me/library", &[("uris", uri)], None).await.map(|_| ())
    }

    async fn track_page(&self, path: &str, offset: u32, saved: bool) -> AppResult<Page<Track>> {
        let value = self.library_page(path, offset).await?;
        Ok(parse_track_page(&value, offset, saved))
    }

    async fn library_page(&self, path: &str, offset: u32) -> AppResult<Value> {
        let params = [("limit", "50".to_string()), ("offset", offset.to_string())];
        self.send(Method::GET, path, &params, None).await?
            .ok_or_else(|| AppError::new("spotify_api", "Spotify returned an unreadable list."))
    }

    pub async fn saved_albums(&self, offset: u32) -> AppResult<Page<Item>> {
        let page = self.library_page("/me/albums", offset).await?;
        let entries = page.get("items").and_then(Value::as_array).map(Vec::as_slice).unwrap_or_default();
        let items = entries.iter().filter_map(|entry| parse_item(entry.get("album")?, "album")).collect();
        Ok(Page { items, next_offset: next_page_offset(&page, offset, entries.len()) })
    }
}

#[cfg(test)]
mod tests {
    use super::super::test_support::*;
    use super::*;

    const TOKEN: &str = r#"{"access_token":"tok","expires_in":3600}"#;

    #[test]
    fn premium_error_detected_from_reason_and_text() {
        assert_eq!(api_error(403, None, r#"{"error":{"status":403,"message":"Player command failed: Premium required","reason":"PREMIUM_REQUIRED"}}"#).code, "spotify_premium_required");
        assert_eq!(api_error(403, None, r#"{"error":{"status":403,"message":"Premium required"}}"#).code, "spotify_premium_required");
    }

    #[test]
    fn plain_text_allowlist_error_detected() {
        let e = api_error(403, None, "User not registered in the Developer Dashboard");
        assert_eq!(e.code, "spotify_not_allowlisted");
    }

    #[test]
    fn no_device_quota_and_rate_limit() {
        assert_eq!(api_error(404, None, r#"{"error":{"status":404,"message":"Player command failed: No active device found","reason":"NO_ACTIVE_DEVICE"}}"#).code, "spotify_no_device");
        assert_eq!(api_error(404, None, r#"{"error":{"status":404,"message":"Device not found"}}"#).code, "spotify_device_gone");
        assert_eq!(api_error(404, None, r#"{"error":{"status":404,"message":"Non existing id"}}"#).code, "spotify_not_found");
        let quota = api_error(429, Some(60), r#"{"error":{"status":429,"message":"Too many requests","reason":"QUOTA_EXCEEDED"}}"#);
        assert_eq!(quota.code, "spotify_quota");
        assert_eq!(quota.retry_after, Some(60));
        assert_eq!(api_error(429, Some(5), "").code, "spotify_rate_limited");
    }

    #[test]
    fn restriction_reasons_are_translated() {
        let e = api_error(403, None, r#"{"error":{"status":403,"message":"Player command failed","reason":"NO_NEXT_TRACK"}}"#);
        assert_eq!(e.code, "spotify_restricted");
        assert!(e.message.contains("next track"));
    }

    #[test]
    fn server_errors_and_unknown_status() {
        assert_eq!(api_error(503, None, "").code, "spotify_unavailable");
        assert_eq!(api_error(418, None, "").code, "spotify_api");
    }

    #[test]
    fn parses_a_track() {
        let value = json!({
            "is_playing": true, "progress_ms": 1000,
            "device": {"id":"d1","name":"Desk","type":"Computer","is_active":true,"volume_percent":40,"supports_volume":true},
            "actions": {"disallows": {"skipping_prev": true}},
            "item": {"name":"Song","uri":"spotify:track:x","duration_ms":5000,
              "artists":[{"name":"A"},{"name":"B"}],
              "album":{"images":[{"url":"big","width":640},{"url":"mid","width":300},{"url":"small","width":64}]}}
        });
        let p = parse_playback(&value);
        assert_eq!(p.title, "Song");
        assert_eq!(p.subtitle, "A, B");
        assert_eq!(p.artwork.as_deref(), Some("mid"));
        assert_eq!(p.device.unwrap().volume_percent, Some(40));
        assert!(!p.can_previous && p.can_next);
        assert!(!p.shuffle && p.repeat == Repeat::Off && p.can_shuffle && p.can_repeat);
    }

    #[test]
    fn parses_shuffle_and_repeat() {
        let p = parse_playback(&json!({"shuffle_state": true, "repeat_state": "track", "actions": {"disallows": {"toggling_shuffle": true}}}));
        assert!(p.shuffle && !p.can_shuffle);
        assert_eq!(p.repeat, Repeat::Track);
        assert_eq!(parse_playback(&json!({"repeat_state": "context"})).repeat, Repeat::Context);
    }

    #[test]
    fn shuffle_and_repeat_send_spotify_states() {
        let (base, log) = mock_server(vec![canned(200, TOKEN), canned(204, ""), canned(204, "")]);
        let (service, _) = service(&base, Some("r"));
        block_on(service.control(Control::Shuffle { on: true })).unwrap();
        block_on(service.control(Control::Repeat { mode: Repeat::Context })).unwrap();
        let log = log.lock().unwrap();
        assert!(log[1].starts_with("PUT /me/player/shuffle?state=true"));
        assert!(log[2].starts_with("PUT /me/player/repeat?state=context"));
    }

    #[test]
    fn controls_deserialize_from_the_frontend_shape() {
        let c: Control = serde_json::from_str(r#"{"action":"repeat","mode":"track"}"#).unwrap();
        assert_eq!(c, Control::Repeat { mode: Repeat::Track });
        let c: Control = serde_json::from_str(r#"{"action":"shuffle","on":false}"#).unwrap();
        assert_eq!(c, Control::Shuffle { on: false });
    }

    #[test]
    fn parses_an_episode_and_a_missing_item() {
        let p = parse_playback(&json!({"is_playing":true,"item":{"name":"Ep","duration_ms":9,"show":{"name":"Pod"},"images":[{"url":"i","width":300}]}}));
        assert_eq!((p.title.as_str(), p.subtitle.as_str()), ("Ep", "Pod"));
        let p = parse_playback(&json!({"is_playing":true,"item":null,"device":null}));
        assert_eq!(p.title, "");
        assert!(p.device.is_none());
    }

    #[test]
    fn playlist_nulls_are_skipped() {
        let page = json!({"items":[null,{"uri":"spotify:playlist:x","name":"P","owner":{"display_name":"O"},"images":null}]});
        let items = parse_items(Some(&page), "playlist");
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].subtitle, "O");
    }

    #[test]
    fn empty_204_means_no_session() {
        let (base, log) = mock_server(vec![
            canned(200, TOKEN),
            canned(200, r#"{"display_name":"Me","id":"me"}"#),
            canned(204, ""),
        ]);
        let (service, _) = service(&base, Some("r"));
        assert_eq!(block_on(service.playback()).unwrap(), None);
        assert_eq!(service.status().display_name.as_deref(), Some("Me"));
        assert!(log.lock().unwrap()[2].contains("authorization: Bearer tok") || log.lock().unwrap()[2].to_lowercase().contains("authorization: bearer tok"));
    }

    #[test]
    fn expired_token_retries_once_after_401() {
        let (base, log) = mock_server(vec![
            canned(200, TOKEN),
            canned(401, r#"{"error":{"status":401,"message":"The access token expired"}}"#),
            canned(200, r#"{"access_token":"tok2","expires_in":3600}"#),
            canned(200, ""),
        ]);
        let (service, _) = service(&base, Some("r"));
        block_on(service.control(Control::Next)).unwrap();
        let log = log.lock().unwrap();
        assert_eq!(log.len(), 4);
        assert!(log[3].to_lowercase().contains("bearer tok2"));
        assert!(log[3].starts_with("POST /me/player/next"));
    }

    #[test]
    fn repeated_401_surfaces_an_error_and_stops() {
        let (base, _) = mock_server(vec![
            canned(200, TOKEN),
            canned(401, "{}"),
            canned(200, r#"{"access_token":"tok2","expires_in":3600}"#),
            canned(401, "{}"),
        ]);
        let (service, _) = service(&base, Some("r"));
        assert_eq!(block_on(service.control(Control::Play)).unwrap_err().code, "spotify_unauthorized");
    }

    #[test]
    fn control_failure_is_never_reported_as_success() {
        let (base, _) = mock_server(vec![
            canned(200, TOKEN),
            canned(403, r#"{"error":{"status":403,"message":"Premium required","reason":"PREMIUM_REQUIRED"}}"#),
        ]);
        let (service, _) = service(&base, Some("r"));
        assert_eq!(block_on(service.control(Control::Pause)).unwrap_err().code, "spotify_premium_required");
    }

    #[test]
    fn retry_after_is_passed_up() {
        let (base, _) = mock_server(vec![
            canned(200, TOKEN),
            Canned { status: 429, headers: vec![("Retry-After", "17")], body: String::new() },
        ]);
        let (service, _) = service(&base, Some("r"));
        assert_eq!(block_on(service.devices()).unwrap_err().retry_after, Some(17));
    }

    #[test]
    fn search_respects_the_dev_mode_limit() {
        let (base, log) = mock_server(vec![
            canned(200, TOKEN),
            canned(200, r#"{"tracks":{"items":[{"uri":"spotify:track:t","name":"T","artists":[{"name":"A"}],"album":{"images":[]}}]},"albums":{"items":[]},"playlists":{"items":[null]}}"#),
        ]);
        let (service, _) = service(&base, Some("r"));
        let items = block_on(service.search("hello world", SearchKind::Track)).unwrap();
        assert_eq!(items.len(), 1);
        assert!(log.lock().unwrap()[1].contains("limit=10"));
    }

    #[test]
    fn album_search_excludes_other_results_and_prioritizes_title_matches() {
        let response = json!({
            "tracks": {"items": [{"uri": "spotify:track:one", "name": "Discovery"}]},
            "albums": {"items": [
                {"uri": "spotify:album:one", "name": "Other album", "album_type": "album"},
                {"uri": "spotify:album:two", "name": "Discovery", "album_type": "single"},
                {"uri": "spotify:album:three", "name": "Discovery (Live)", "album_type": "album"},
                {"uri": "spotify:album:four", "name": "DISCOVERY", "album_type": "album"}
            ]}
        });
        let (base, log) = mock_server(vec![canned(200, TOKEN), canned(200, &response.to_string())]);
        let (service, _) = service(&base, Some("r"));
        let items = block_on(service.search("discovery", SearchKind::Album)).unwrap();
        assert_eq!(items.iter().map(|item| item.name.as_str()).collect::<Vec<_>>(), ["DISCOVERY", "Discovery", "Discovery (Live)", "Other album"]);
        assert!(log.lock().unwrap()[1].contains("type=album&limit=10"));
    }

    #[test]
    fn album_tracks_follow_pages_and_keep_the_original_playback_offset() {
        let (base, log) = mock_server(vec![
            canned(200, TOKEN),
            canned(200, r#"{"items":[null,{"uri":"spotify:track:b","track_number":2,"is_playable":false}],"next":"next-page"}"#),
            canned(200, r#"{"items":[{"uri":"spotify:track:c","disc_number":2,"track_number":1}],"next":null}"#),
            canned(204, ""),
        ]);
        let (service, _) = service(&base, Some("r"));
        let tracks = block_on(service.album_tracks("abc")).unwrap();
        assert_eq!(tracks.len(), 2);
        assert!(!tracks[0].playable);
        assert_eq!((tracks[1].disc_number, tracks[1].position), (2, 2));
        block_on(service.play_uri("spotify:album:abc", Some("device"), Some(tracks[1].position))).unwrap();
        let log = log.lock().unwrap();
        assert!(log[2].starts_with("GET /albums/abc/tracks?limit=50&offset=2"));
        assert!(log[3].contains(r#""context_uri":"spotify:album:abc","offset":{"position":2}"#));
    }

    #[test]
    fn liked_tracks_unwrap_saved_tracks_and_report_missing_permission() {
        let (base, log) = mock_server(vec![
            canned(200, TOKEN),
            canned(200, r#"{"items":[{"track":null},{"track":{"uri":"spotify:track:a","name":"Saved","duration_ms":42000}}],"next":"next-page"}"#),
            canned(403, r#"{"error":{"message":"Insufficient client scope"}}"#),
        ]);
        let (service, _) = service(&base, Some("r"));
        let page = block_on(service.liked_tracks(50)).unwrap();
        assert_eq!(page.next_offset, Some(52));
        assert_eq!(page.items[0].position, 51);
        assert_eq!(page.items[0].duration_ms, 42_000);
        assert_eq!(block_on(service.liked_tracks(52)).unwrap_err().code, "spotify_missing_scope");
        assert!(log.lock().unwrap()[1].starts_with("GET /me/tracks?limit=50&offset=50"));
    }

    #[test]
    fn liked_track_changes_use_the_library_endpoints() {
        let (base, log) = mock_server(vec![canned(200, TOKEN), canned(200, "[true,false]"), canned(200, ""), canned(200, "")]);
        let (service, _) = service(&base, Some("r"));
        let uris = ["spotify:track:a".to_string(), "spotify:track:b".to_string()];
        assert_eq!(block_on(service.tracks_liked(&uris)).unwrap(), vec![true, false]);
        block_on(service.set_track_liked(uris[1].clone(), true)).unwrap();
        block_on(service.set_track_liked(uris[0].clone(), false)).unwrap();
        let log = log.lock().unwrap();
        assert!(log[1].starts_with("GET /me/library/contains?uris=spotify%3Atrack%3Aa%2Cspotify%3Atrack%3Ab"));
        assert!(log[2].starts_with("PUT /me/library?uris=spotify%3Atrack%3Ab"));
        assert!(log[3].starts_with("DELETE /me/library?uris=spotify%3Atrack%3Aa"));
    }

    #[test]
    fn saved_albums_unwrap_items_and_paginate_past_null_entries() {
        let (base, log) = mock_server(vec![
            canned(200, TOKEN),
            canned(200, r#"{"items":[{"album":null},{"album":{"uri":"spotify:album:a","name":"Saved","artists":[{"name":"Artist"}]}}],"next":"next-page"}"#),
        ]);
        let (service, _) = service(&base, Some("r"));
        let page = block_on(service.saved_albums(50)).unwrap();
        assert_eq!(page.next_offset, Some(52));
        assert_eq!(page.items.len(), 1);
        assert_eq!(page.items[0].kind, "album");
        assert_eq!(page.items[0].subtitle, "Artist");
        assert!(log.lock().unwrap()[1].starts_with("GET /me/albums?limit=50&offset=50"));
    }

    #[test]
    fn play_uri_uses_the_right_body_shape() {
        let (base, log) = mock_server(vec![canned(200, TOKEN), canned(204, ""), canned(204, "")]);
        let (service, _) = service(&base, Some("r"));
        block_on(service.play_uri("spotify:track:t", None, None)).unwrap();
        block_on(service.play_uri("spotify:playlist:p", None, None)).unwrap();
        let log = log.lock().unwrap();
        assert!(log[1].contains(r#""uris":["spotify:track:t"]"#));
        assert!(log[2].contains(r#""context_uri":"spotify:playlist:p""#));
    }

    const NO_DEVICE: &str = r#"{"error":{"status":404,"message":"Player command failed: No active device found","reason":"NO_ACTIVE_DEVICE"}}"#;
    const IDLE_DEVICES: &str = r#"{"devices":[
        {"id":"phone","name":"Phone","type":"Smartphone","is_active":false,"supports_volume":true},
        {"id":"web","name":"Web Player (Chrome)","type":"Computer","is_active":false,"supports_volume":true}]}"#;

    #[test]
    fn with_no_active_device_play_uri_targets_an_idle_computer() {
        let (base, log) = mock_server(vec![canned(200, TOKEN), canned(404, NO_DEVICE), canned(200, IDLE_DEVICES), canned(204, "")]);
        let (service, _) = service(&base, Some("r"));
        block_on(service.play_uri("spotify:playlist:p", None, None)).unwrap();
        let log = log.lock().unwrap();
        assert!(log[2].starts_with("GET /me/player/devices"));
        assert!(log[3].starts_with("PUT /me/player/play?device_id=web"));
        assert!(log[3].contains(r#""context_uri":"spotify:playlist:p""#));
    }

    #[test]
    fn with_no_active_device_resume_transfers_to_an_idle_device() {
        let (base, log) = mock_server(vec![canned(200, TOKEN), canned(404, NO_DEVICE), canned(200, IDLE_DEVICES), canned(204, "")]);
        let (service, _) = service(&base, Some("r"));
        block_on(service.control(Control::Play)).unwrap();
        let log = log.lock().unwrap();
        assert!(log[3].starts_with("PUT /me/player "));
        assert!(log[3].contains(r#""device_ids":["web"]"#) && log[3].contains(r#""play":true"#));
    }

    #[test]
    fn with_no_devices_at_all_the_real_error_is_kept() {
        let (base, _) = mock_server(vec![canned(200, TOKEN), canned(404, NO_DEVICE), canned(200, r#"{"devices":[]}"#)]);
        let (service, _) = service(&base, Some("r"));
        assert_eq!(block_on(service.play_uri("spotify:track:t", None, None)).unwrap_err().code, "spotify_no_device");
    }

    #[test]
    fn other_controls_never_wake_a_device() {
        let (base, log) = mock_server(vec![canned(200, TOKEN), canned(404, NO_DEVICE)]);
        let (service, _) = service(&base, Some("r"));
        assert_eq!(block_on(service.control(Control::Next)).unwrap_err().code, "spotify_no_device");
        assert_eq!(log.lock().unwrap().len(), 2);
    }

    #[test]
    fn fallback_prefers_a_computer() {
        let device = |id: Option<&str>, kind: &str| Device {
            id: id.map(str::to_string),
            name: String::new(),
            kind: kind.into(),
            is_active: false,
            volume_percent: None,
            supports_volume: false,
        };
        assert_eq!(fallback_device(&[device(Some("s"), "Speaker"), device(Some("c"), "Computer")]), Some("c"));
        assert_eq!(fallback_device(&[device(None, "Computer"), device(Some("s"), "Speaker")]), Some("s"));
        assert_eq!(fallback_device(&[]), None);
        let mut own = device(Some("here"), "Computer");
        own.name = OWN_DEVICE_NAME.into();
        assert_eq!(fallback_device(&[device(Some("c"), "Computer"), own]), Some("here"));
    }
}
