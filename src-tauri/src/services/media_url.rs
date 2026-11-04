//! The single place external URLs are interpreted. Nothing a user types, a page
//! reports or settings restore reaches a webview without passing through here.

use crate::error::{AppError, AppResult};
use serde::{Deserialize, Serialize};
use url::Url;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(tag = "kind", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum ParsedMedia {
    Youtube {
        video_id: Option<String>,
        playlist_id: Option<String>,
        start_seconds: Option<u32>,
        canonical_url: String,
    },
    Spotify {
        entity: String,
        id: String,
        uri: String,
        canonical_url: String,
    },
}

fn valid_video_id(id: &str) -> bool {
    id.len() == 11 && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

fn valid_playlist_id(id: &str) -> bool {
    (2..=64).contains(&id.len()) && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

fn valid_spotify_id(id: &str) -> bool {
    id.len() == 22 && id.bytes().all(|b| b.is_ascii_alphanumeric())
}

fn host_is(url: &Url, domain: &str) -> bool {
    url.host_str().is_some_and(|h| {
        let h = h.to_ascii_lowercase();
        h == domain || h.ends_with(&format!(".{domain}"))
    })
}

/// Accepts a URL as people paste it, including without a scheme. Only HTTPS and
/// plain HTTP count; `javascript:`, `file:` and the rest are never URLs here.
fn lenient_url(input: &str) -> Option<Url> {
    let parsed = Url::parse(input).ok().filter(|u| u.has_host());
    let parsed = parsed.or_else(|| Url::parse(&format!("https://{input}")).ok())?;
    matches!(parsed.scheme(), "http" | "https").then_some(parsed)
}

/// Understands "90", "1m30s", "1h2m3s" and "90s".
fn parse_time(value: &str) -> Option<u32> {
    if let Ok(n) = value.parse::<u32>() {
        return Some(n);
    }
    let mut total: u32 = 0;
    let mut digits = String::new();
    for c in value.chars() {
        if c.is_ascii_digit() {
            digits.push(c);
            continue;
        }
        let n: u32 = digits.parse().ok()?;
        digits.clear();
        let factor = match c {
            'h' => 3600,
            'm' => 60,
            's' => 1,
            _ => return None,
        };
        total = total.checked_add(n.checked_mul(factor)?)?;
    }
    digits.is_empty().then_some(total)
}

pub fn parse_youtube(input: &str) -> AppResult<ParsedMedia> {
    let input = input.trim();
    let invalid = || {
        AppError::new(
            "invalid_url",
            "That doesn't look like a YouTube video or playlist link. Try a link such as youtube.com/watch?v=…",
        )
    };
    if input.is_empty() {
        return Err(AppError::new("invalid_url", "Paste a YouTube link first."));
    }
    if valid_video_id(input) {
        return Ok(youtube(Some(input.to_string()), None, None));
    }
    let url = lenient_url(input).ok_or_else(invalid)?;
    let is_short_host = host_is(&url, "youtu.be");
    if !(is_short_host || host_is(&url, "youtube.com") || host_is(&url, "youtube-nocookie.com")) {
        return Err(invalid());
    }
    let query = |name: &str| url.query_pairs().find(|(k, _)| k == name).map(|(_, v)| v.into_owned());
    let segments: Vec<&str> = url.path_segments().map(|s| s.filter(|p| !p.is_empty()).collect()).unwrap_or_default();

    let video_id = if is_short_host {
        segments.first().map(|s| s.to_string())
    } else {
        match segments.as_slice() {
            ["watch"] => query("v"),
            ["embed", "videoseries"] | ["playlist"] => None,
            ["embed" | "shorts" | "live" | "v" | "e", id, ..] => Some(id.to_string()),
            _ => None,
        }
    };
    if let Some(id) = &video_id {
        if !valid_video_id(id) {
            return Err(AppError::new("invalid_url", "That link has a malformed video ID."));
        }
    }
    let playlist_id = query("list");
    if let Some(id) = &playlist_id {
        if !valid_playlist_id(id) {
            return Err(AppError::new("invalid_url", "That link has a malformed playlist ID."));
        }
    }
    if video_id.is_none() && playlist_id.is_none() {
        return Err(AppError::new(
            "invalid_url",
            "That YouTube link isn't a video or playlist. Channel and search pages open in Browse mode.",
        ));
    }
    let start = query("t").or_else(|| query("start")).and_then(|t| parse_time(&t)).filter(|t| *t > 0);
    Ok(youtube(video_id, playlist_id, start))
}

fn youtube(video_id: Option<String>, playlist_id: Option<String>, start_seconds: Option<u32>) -> ParsedMedia {
    let canonical_url = match (&video_id, &playlist_id) {
        (Some(v), Some(l)) => format!("https://www.youtube.com/watch?v={v}&list={l}"),
        (Some(v), None) => format!("https://www.youtube.com/watch?v={v}"),
        (None, Some(l)) => format!("https://www.youtube.com/playlist?list={l}"),
        (None, None) => unreachable!("callers require a video or a playlist"),
    };
    ParsedMedia::Youtube {
        video_id,
        playlist_id,
        start_seconds,
        canonical_url,
    }
}

const SPOTIFY_ENTITIES: [&str; 6] = ["track", "album", "playlist", "episode", "show", "artist"];

pub fn parse_spotify(input: &str) -> AppResult<ParsedMedia> {
    let input = input.trim();
    let invalid = || {
        AppError::new(
            "invalid_url",
            "That doesn't look like a Spotify link. Use a track, album, playlist, show or episode link from open.spotify.com.",
        )
    };
    if input.is_empty() {
        return Err(AppError::new("invalid_url", "Paste a Spotify link first."));
    }
    let (entity, id) = if let Some(rest) = input.strip_prefix("spotify:") {
        let mut parts = rest.split(':');
        match (parts.next(), parts.next(), parts.next()) {
            (Some(entity), Some(id), None) => (entity.to_string(), id.to_string()),
            _ => return Err(invalid()),
        }
    } else {
        let url = lenient_url(input).ok_or_else(invalid)?;
        if url.host_str().map(str::to_ascii_lowercase).as_deref() != Some("open.spotify.com") {
            return Err(invalid());
        }
        let segments: Vec<&str> = url.path_segments().map(|s| s.filter(|p| !p.is_empty()).collect()).unwrap_or_default();
        // Localized links look like /intl-de/track/<id>; embed links like /embed/track/<id>.
        let tail: &[&str] = match segments.as_slice() {
            [first, rest @ ..] if first.starts_with("intl-") || *first == "embed" => rest,
            all => all,
        };
        match tail {
            [entity, id, ..] => (entity.to_string(), id.to_string()),
            _ => return Err(invalid()),
        }
    };
    if !SPOTIFY_ENTITIES.contains(&entity.as_str()) || !valid_spotify_id(&id) {
        return Err(invalid());
    }
    Ok(ParsedMedia::Spotify {
        uri: format!("spotify:{entity}:{id}"),
        canonical_url: format!("https://open.spotify.com/{entity}/{id}"),
        entity,
        id,
    })
}

/// Whether a URL may be handed to the default browser.
pub fn is_external_safe(url: &Url) -> bool {
    matches!(url.scheme(), "https" | "http") && url.has_host()
}

/// A YouTube search to open in the default browser, used when there's no API key.
pub fn youtube_search_url(query: &str) -> Url {
    let mut url = Url::parse("https://www.youtube.com/results").expect("static URL parses");
    url.query_pairs_mut().append_pair("search_query", query.trim());
    url
}

/// The oEmbed request for already-validated media, which is the supported way
/// to get a title and thumbnail without an account.
pub fn oembed_url(media: &ParsedMedia) -> Url {
    let (base, canonical) = match media {
        ParsedMedia::Youtube { canonical_url, .. } => ("https://www.youtube.com/oembed?format=json", canonical_url),
        ParsedMedia::Spotify { canonical_url, .. } => ("https://open.spotify.com/oembed?", canonical_url),
    };
    let mut url = Url::parse(base).expect("static URL parses");
    url.query_pairs_mut().append_pair("url", canonical);
    url
}

#[cfg(test)]
mod tests {
    use super::*;

    const V: &str = "dQw4w9WgXcQ";
    const L: &str = "PLrAXtmErZgOeiKm4sgNOknGvNjby9efdf";
    const S: &str = "4uLU6hMCjMI75M1A2tKUQC";

    fn video(input: &str) -> Option<String> {
        match parse_youtube(input).unwrap() {
            ParsedMedia::Youtube { video_id, .. } => video_id,
            _ => panic!(),
        }
    }

    #[test]
    fn youtube_accepts_every_common_form() {
        for input in [
            format!("https://www.youtube.com/watch?v={V}"),
            format!("https://youtube.com/watch?feature=share&v={V}"),
            format!("http://m.youtube.com/watch?v={V}"),
            format!("https://music.youtube.com/watch?v={V}"),
            format!("https://youtu.be/{V}"),
            format!("https://youtu.be/{V}?si=abc"),
            format!("https://www.youtube.com/embed/{V}"),
            format!("https://www.youtube-nocookie.com/embed/{V}"),
            format!("https://www.youtube.com/shorts/{V}"),
            format!("https://www.youtube.com/live/{V}"),
            format!("youtube.com/watch?v={V}"),
            format!("  youtu.be/{V}  "),
            V.to_string(),
        ] {
            assert_eq!(video(&input).as_deref(), Some(V), "{input}");
        }
    }

    #[test]
    fn youtube_extracts_playlist_and_start() {
        let parsed = parse_youtube(&format!("https://www.youtube.com/watch?v={V}&list={L}&t=1m30s")).unwrap();
        let ParsedMedia::Youtube { video_id, playlist_id, start_seconds, canonical_url } = parsed else { panic!() };
        assert_eq!(video_id.as_deref(), Some(V));
        assert_eq!(playlist_id.as_deref(), Some(L));
        assert_eq!(start_seconds, Some(90));
        assert!(canonical_url.contains(L));
    }

    #[test]
    fn youtube_playlist_only() {
        let parsed = parse_youtube(&format!("https://www.youtube.com/playlist?list={L}")).unwrap();
        let ParsedMedia::Youtube { video_id, playlist_id, .. } = parsed else { panic!() };
        assert_eq!(video_id, None);
        assert_eq!(playlist_id.as_deref(), Some(L));
    }

    #[test]
    fn youtube_rejects_bad_input() {
        for input in [
            "",
            "   ",
            "not a url at all",
            "https://evil.example.com/watch?v=dQw4w9WgXcQ",
            "https://youtube.com.evil.example/watch?v=dQw4w9WgXcQ",
            "https://notyoutube.com/watch?v=dQw4w9WgXcQ",
            "javascript:alert(1)",
            "file:///C:/Windows/win.ini",
            "https://www.youtube.com/watch?v=short",
            "https://www.youtube.com/watch?v=dQw4w9WgXc\"><script>",
            "https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=bad%22id",
            "https://www.youtube.com/@somechannel",
            "https://www.youtube.com/",
        ] {
            assert!(parse_youtube(input).is_err(), "{input}");
        }
    }

    #[test]
    fn time_parsing() {
        assert_eq!(parse_time("90"), Some(90));
        assert_eq!(parse_time("90s"), Some(90));
        assert_eq!(parse_time("1h2m3s"), Some(3723));
        assert_eq!(parse_time("abc"), None);
        assert_eq!(parse_time("1m30"), None);
    }

    #[test]
    fn spotify_accepts_common_forms() {
        for (input, uri) in [
            (format!("https://open.spotify.com/track/{S}"), format!("spotify:track:{S}")),
            (format!("https://open.spotify.com/track/{S}?si=abc"), format!("spotify:track:{S}")),
            (format!("https://open.spotify.com/intl-de/album/{S}"), format!("spotify:album:{S}")),
            (format!("https://open.spotify.com/embed/playlist/{S}"), format!("spotify:playlist:{S}")),
            (format!("open.spotify.com/episode/{S}"), format!("spotify:episode:{S}")),
            (format!("https://open.spotify.com/show/{S}"), format!("spotify:show:{S}")),
            (format!("spotify:track:{S}"), format!("spotify:track:{S}")),
        ] {
            let ParsedMedia::Spotify { uri: got, .. } = parse_spotify(&input).unwrap() else { panic!() };
            assert_eq!(got, uri, "{input}");
        }
    }

    #[test]
    fn spotify_rejects_bad_input() {
        for input in [
            "",
            "https://evil.example.com/track/4uLU6hMCjMI75M1A2tKUQC",
            "https://open.spotify.com.evil.example/track/4uLU6hMCjMI75M1A2tKUQC",
            "https://open.spotify.com/track/short",
            "https://open.spotify.com/user/4uLU6hMCjMI75M1A2tKUQC",
            "https://open.spotify.com/",
            "spotify:track:short",
            "spotify:track:4uLU6hMCjMI75M1A2tKUQC:extra",
            "javascript:alert(1)",
        ] {
            assert!(parse_spotify(input).is_err(), "{input}");
        }
    }

    #[test]
    fn external_only_allows_web_urls() {
        let safe = |s: &str| is_external_safe(&Url::parse(s).unwrap());
        assert!(safe("https://example.com/"));
        assert!(!safe("file:///C:/Windows/System32/calc.exe"));
        assert!(!safe("javascript:alert(1)"));
        assert!(!safe("ms-settings:privacy"));
    }

    #[test]
    fn external_search_is_encoded() {
        let search = youtube_search_url(" lofi & chill ");
        assert_eq!(search.host_str(), Some("www.youtube.com"));
        assert_eq!(search.query(), Some("search_query=lofi+%26+chill"));
    }

    #[test]
    fn oembed_targets_official_endpoints() {
        let yt = oembed_url(&parse_youtube(V).unwrap());
        assert_eq!(yt.host_str(), Some("www.youtube.com"));
        let sp = oembed_url(&parse_spotify(&format!("spotify:track:{S}")).unwrap());
        assert_eq!(sp.host_str(), Some("open.spotify.com"));
    }
}
