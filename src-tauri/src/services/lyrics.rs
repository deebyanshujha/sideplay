//! Lyrics for AFTERGLOW, from several free sources in turn:
//!
//! 1. LRCLIB (lrclib.net), an open lyrics database: time-synced lyrics.
//! 2. NetEase Cloud Music's public web endpoints: time-synced, with good coverage of
//!    recent Indian film music. Unofficial, so it may change without notice.
//! 3. JioSaavn's public web endpoints, then lyrics.ovh: plain lyrics without timing,
//!    for older and regional songs the others don't have. JioSaavn's is unofficial too.
//!
//! LRCLIB and NetEase are asked at the same time. A result is used only when its song
//! name, artist and length agree with what's playing, because a confident wrong song
//! is worse than none. Only the title, artist and length are ever sent.

use crate::error::{AppError, AppResult};
use crate::services::youtube_api::decode_entities;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;
use std::sync::Mutex;
use std::time::Duration;

/// A different length by more than this is a different recording, not the same song.
const MAX_DURATION_DELTA: f64 = 150.0;
/// With no artist in common, only a near-identical length makes it the same song.
const STRANGER_DURATION_DELTA: f64 = 2.0;
/// Plain lyrics have no timing to rely on, so their length must agree more closely.
const PLAIN_DURATION_DELTA: f64 = 15.0;
const CACHE_LIMIT: usize = 200;

#[derive(Debug, Clone, Copy, Deserialize, PartialEq)]
#[serde(rename_all = "kebab-case")]
pub enum Source {
    Spotify,
    SpotifyEmbed,
    Youtube,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LyricsQuery {
    pub title: String,
    /// Spotify's artists, or the YouTube channel.
    pub artist: String,
    pub duration_seconds: f64,
    pub source: Source,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Line {
    /// Seconds from the start of the song.
    pub time: f64,
    /// Empty for an instrumental break.
    pub text: String,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Lyrics {
    /// Timed lines. Empty when only plain lyrics were found.
    pub lines: Vec<Line>,
    /// Untimed lines, used only when no timed ones exist.
    pub plain: Vec<String>,
    pub synced: bool,
    pub instrumental: bool,
    pub track: String,
    pub artist: String,
    /// Where they came from, as shown to the user.
    pub source: String,
    /// The playing item's length minus the song's, when both are known. A music video
    /// with an intro is longer than the song, so its lyrics need lining up.
    pub duration_delta: Option<f64>,
}

/// One song as a source describes it.
#[derive(Debug, Clone, Default)]
struct Candidate {
    track: String,
    artist: String,
    duration: Option<f64>,
    synced: Option<String>,
    plain: Option<String>,
    instrumental: bool,
    source: &'static str,
}

/// Parses LRC: `[mm:ss.xx]` stamps (several may share a line) and the `[offset:]` tag.
pub fn parse_lrc(text: &str) -> Vec<Line> {
    let mut offset = 0.0;
    let mut lines = Vec::new();
    for raw in text.lines() {
        let mut rest = raw.trim();
        let mut stamps = Vec::new();
        while let Some(tag) = rest.strip_prefix('[').and_then(|r| r.split_once(']')) {
            let (inside, after) = tag;
            if let Some(ms) = inside.strip_prefix("offset:") {
                // Positive offsets make lyrics appear sooner.
                offset = ms.trim().parse::<f64>().unwrap_or(0.0) / 1000.0;
            } else if let Some(time) = parse_stamp(inside) {
                stamps.push(time);
            }
            rest = after;
        }
        let words = rest.trim().to_string();
        if is_credit(&words) {
            continue;
        }
        for time in stamps {
            lines.push(Line { time, text: words.clone() });
        }
    }
    for line in &mut lines {
        line.time = (line.time - offset).max(0.0);
    }
    lines.sort_by(|a, b| a.time.total_cmp(&b.time));
    lines
}

/// Credit lines some sources put at the top of the lyrics ("作词 : …", "Composer: …").
fn is_credit(text: &str) -> bool {
    const LABELS: &[&str] = &["作词", "作曲", "编曲", "制作人", "词", "曲", "lyricist", "lyrics by", "composer", "music by", "producer", "arranger"];
    let Some((label, _)) = text.split_once([':', '：']) else { return false };
    let label = label.trim().to_lowercase();
    LABELS.contains(&label.as_str())
}

fn parse_stamp(stamp: &str) -> Option<f64> {
    let (minutes, seconds) = stamp.split_once(':')?;
    let minutes: f64 = minutes.trim().parse().ok()?;
    // Some files write mm:ss:xx instead of mm:ss.xx.
    let seconds: f64 = seconds.trim().replacen(':', ".", 1).parse().ok()?;
    (minutes >= 0.0 && (0.0..60.0).contains(&seconds)).then_some(minutes * 60.0 + seconds)
}

/// Words that mark a bracket as describing the upload rather than naming the song.
const NOISE: &[&str] = &[
    "official", "video", "audio", "lyric", "visuali", "hd", "4k", "mv", "m/v", "remaster", "explicit", "clean", "color coded", "full song",
    "music", "live", "performance", "version", "edit", "extended", "hq",
];

fn is_noise(inner: &str) -> bool {
    let lower = inner.to_lowercase();
    NOISE.iter().any(|word| lower.contains(word))
}

/// Removes every bracketed part, or only the ones `keep` rejects.
fn strip_brackets(text: &str, keep: impl Fn(&str) -> bool) -> String {
    let mut text = text.to_string();
    for (open, close) in [('(', ')'), ('[', ']'), ('【', '】')] {
        let mut out = String::new();
        let mut rest = text.as_str();
        while let Some(start) = rest.find(open) {
            let Some(len) = rest[start..].find(close) else { break };
            let inner = &rest[start + open.len_utf8()..start + len];
            out.push_str(&rest[..start]);
            if keep(inner) {
                out.push_str(&rest[start..start + len + close.len_utf8()]);
            }
            rest = &rest[start + len + close.len_utf8()..];
        }
        out.push_str(rest);
        text = out;
    }
    text
}

/// Removes "(Official Music Video)", "[4K]", "| Album" and featured artists, which
/// lyrics databases don't include in the song name.
pub fn clean_title(title: &str) -> String {
    let first = title.split(" | ").next().unwrap_or(title);
    let mut text = strip_brackets(first, |inner| {
        let lower = inner.to_lowercase();
        !is_noise(inner) && !lower.starts_with("feat") && !lower.starts_with("ft")
    });
    // "Song - Remastered 2011", "Song - From "Film"" on Spotify.
    if let Some((name, suffix)) = text.rsplit_once(" - ") {
        if is_noise(suffix) || suffix.to_lowercase().starts_with("from ") {
            text = name.to_string();
        }
    }
    for marker in [" feat. ", " ft. ", " feat ", " ft "] {
        if let Some(i) = text.to_lowercase().find(marker) {
            text.truncate(i);
        }
    }
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// The artist and song a playing item most likely is.
pub fn identify(query: &LyricsQuery) -> (String, String) {
    let first_artist = query.artist.split(", ").next().unwrap_or(&query.artist).trim().to_string();
    if query.source != Source::Youtube {
        return (first_artist, clean_title(&query.title));
    }
    // YouTube: "Artist - Song (Official Video)", or the song alone on the artist's channel.
    let cleaned = clean_title(&query.title);
    for dash in [" - ", " – ", " — "] {
        if let Some((artist, song)) = cleaned.split_once(dash) {
            return (artist.trim().to_string(), song.trim().to_string());
        }
    }
    let channel = first_artist.trim_end_matches(" - Topic").trim_end_matches("VEVO").trim_end_matches("Official").trim().to_string();
    (channel, cleaned)
}

fn normalize(text: &str) -> String {
    text.to_lowercase().chars().filter(|c| c.is_alphanumeric()).collect()
}

/// The name without anything in brackets: "Bardaasht (From "Humraaz")" is "bardaasht".
fn core_title(title: &str) -> String {
    let cleaned = clean_title(title);
    // "Song - Lofi": the kind of take is compared separately, by `variants`.
    let name = match cleaned.rsplit_once(" - ") {
        Some((name, suffix)) if !variants(suffix).is_empty() => name,
        _ => cleaned.as_str(),
    };
    normalize(&strip_brackets(name, |_| false))
}

/// Words that make a recording a different take on the song, with different timing.
const VARIANTS: &[&str] = &[
    "live", "remix", "acoustic", "instrumental", "karaoke", "cover", "lofi", "lo-fi", "slowed", "reverb", "unplugged", "reprise", "mashup", "sped up",
    "female", "male version", "8d",
];

fn variants(title: &str) -> Vec<&'static str> {
    let lower = title.to_lowercase();
    VARIANTS.iter().copied().filter(|v| lower.contains(v)).collect()
}

/// The same name once brackets are set aside, and the same kind of recording.
fn same_song(wanted: &str, found: &str) -> bool {
    let a = core_title(wanted);
    !a.is_empty() && a == core_title(found) && variants(wanted) == variants(found)
}

fn same_artist(wanted: &str, found: &str) -> bool {
    let names = |text: &str| {
        text.split([',', '&', '/'])
            .flat_map(|part| part.split(" and "))
            .map(normalize)
            .filter(|n| n.len() >= 3)
            .collect::<Vec<_>>()
    };
    let found = names(found);
    names(wanted).iter().any(|w| found.iter().any(|f| f.contains(w.as_str()) || w.contains(f.as_str())))
}

/// The candidate that is the same song, preferring the same artist, then the closest length.
fn choose(candidates: &[Candidate], song: &str, artists: &str, duration: f64, max_delta: f64) -> Option<(Candidate, Option<f64>)> {
    candidates
        .iter()
        .filter(|c| same_song(song, &c.track))
        .map(|c| (c, (duration > 0.0).then_some(()).and(c.duration).map(|d| duration - d)))
        .filter(|(c, delta)| {
            let gap = delta.map_or(0.0, f64::abs);
            gap <= max_delta && (same_artist(artists, &c.artist) || (delta.is_some() && gap <= STRANGER_DURATION_DELTA))
        })
        .min_by(|(a, da), (b, db)| {
            let key = |c: &Candidate, d: &Option<f64>| (!same_artist(artists, &c.artist), d.map_or(0.0, f64::abs));
            let (ka, kb) = (key(a, da), key(b, db));
            ka.0.cmp(&kb.0).then(ka.1.total_cmp(&kb.1))
        })
        .map(|(c, delta)| (c.clone(), delta))
}

/// Where each source lives, so tests can point them at a local server.
pub struct Endpoints {
    pub lrclib: String,
    pub netease: String,
    pub saavn: String,
    pub ovh: String,
}

impl Default for Endpoints {
    fn default() -> Self {
        Self {
            lrclib: "https://lrclib.net".into(),
            netease: "https://music.163.com".into(),
            saavn: "https://www.jiosaavn.com".into(),
            ovh: "https://api.lyrics.ovh".into(),
        }
    }
}

pub struct LyricsService {
    http: reqwest::Client,
    endpoints: Endpoints,
    cache: Mutex<HashMap<String, Option<Lyrics>>>,
}

fn unavailable(source: &str) -> AppError {
    AppError::new("lyrics_unavailable", format!("{source} isn't answering right now."))
}

impl LyricsService {
    pub fn new(endpoints: Endpoints) -> Self {
        Self {
            http: reqwest::Client::builder()
                .timeout(Duration::from_secs(8))
                // LRCLIB asks clients to identify themselves.
                .user_agent(concat!("SIDEPLAY/", env!("CARGO_PKG_VERSION"), " (Windows desktop player)"))
                .build()
                .expect("HTTP client builds"),
            endpoints,
            cache: Mutex::new(HashMap::new()),
        }
    }

    /// GET returning JSON, with one retry when the server is briefly overloaded.
    async fn json(&self, url: &str, params: &[(&str, &str)], source: &str) -> AppResult<Value> {
        let request = || self.http.get(url).query(params).send();
        let unreachable = |_| AppError::new("network", "Couldn't reach the lyrics services.");
        let mut response = request().await.map_err(unreachable)?;
        if response.status().is_server_error() {
            tokio::time::sleep(Duration::from_millis(1200)).await;
            response = request().await.map_err(unreachable)?;
        }
        if response.status() == reqwest::StatusCode::NOT_FOUND {
            return Ok(Value::Null);
        }
        if !response.status().is_success() {
            return Err(unavailable(source));
        }
        response.json().await.map_err(|_| unavailable(source))
    }

    async fn lrclib(&self, params: &[(&str, &str)]) -> AppResult<Vec<Candidate>> {
        let value = self.json(&format!("{}/api/search", self.endpoints.lrclib), params, "LRCLIB").await?;
        Ok(value
            .as_array()
            .into_iter()
            .flatten()
            .map(|r| Candidate {
                track: text(r, "trackName"),
                artist: text(r, "artistName"),
                duration: r.get("duration").and_then(Value::as_f64),
                synced: r.get("syncedLyrics").and_then(Value::as_str).filter(|s| !s.trim().is_empty()).map(str::to_string),
                plain: r.get("plainLyrics").and_then(Value::as_str).filter(|s| !s.trim().is_empty()).map(str::to_string),
                instrumental: r.get("instrumental").and_then(Value::as_bool).unwrap_or(false),
                source: "LRCLIB",
            })
            .collect())
    }

    /// Searches, then fetches lyrics for the few results that are the same song.
    async fn netease(&self, song: &str, artist: &str) -> AppResult<Vec<Candidate>> {
        let query = format!("{song} {artist}");
        let found = self
            .json(&format!("{}/api/search/get", self.endpoints.netease), &[("s", &query), ("type", "1"), ("limit", "10")], "NetEase")
            .await?;
        let songs: Vec<&Value> = found["result"]["songs"].as_array().into_iter().flatten().filter(|s| same_song(song, &text(s, "name"))).take(3).collect();
        let mut out = Vec::new();
        for s in songs {
            let Some(id) = s.get("id").and_then(Value::as_u64) else { continue };
            let lyric = self.json(&format!("{}/api/song/lyric", self.endpoints.netease), &[("id", &id.to_string()), ("lv", "1")], "NetEase").await?;
            let lrc = lyric["lrc"]["lyric"].as_str().unwrap_or("");
            // Some entries carry a single placeholder line rather than lyrics.
            let timed = parse_lrc(lrc).iter().filter(|l| !l.text.is_empty()).count();
            out.push(Candidate {
                track: text(s, "name"),
                artist: s["artists"].as_array().into_iter().flatten().map(|a| text(a, "name")).collect::<Vec<_>>().join(", "),
                duration: s.get("duration").and_then(Value::as_f64).map(|ms| ms / 1000.0),
                synced: (timed >= 3).then(|| lrc.to_string()),
                instrumental: lyric.get("pureMusic").and_then(Value::as_bool).unwrap_or(false),
                source: "NetEase Cloud Music",
                ..Default::default()
            });
        }
        Ok(out)
    }

    async fn saavn(&self, song: &str, artist: &str) -> AppResult<Vec<Candidate>> {
        let api = format!("{}/api.php", self.endpoints.saavn);
        let common = [("_format", "json"), ("_marker", "0"), ("api_version", "4"), ("ctx", "web6dot0")];
        let query = format!("{song} {artist}");
        let mut params = vec![("__call", "search.getResults"), ("q", query.as_str()), ("n", "5")];
        params.extend(common);
        let found = self.json(&api, &params, "JioSaavn").await?;
        let Some(hit) = found["results"]
            .as_array()
            .into_iter()
            .flatten()
            .find(|r| same_song(song, &decode_entities(&text(r, "title"))) && r["more_info"]["has_lyrics"] == "true")
        else {
            return Ok(Vec::new());
        };
        let id = text(hit, "id");
        let mut params = vec![("__call", "lyrics.getLyrics"), ("lyrics_id", id.as_str())];
        params.extend(common);
        let lyric = self.json(&api, &params, "JioSaavn").await?;
        let plain = decode_entities(&text(&lyric, "lyrics").replace("<br>", "\n"));
        Ok(vec![Candidate {
            track: decode_entities(&text(hit, "title")),
            // "Anuradha Paudwal, Udit Narayan - Major Saab": singers, then the album.
            artist: decode_entities(&text(hit, "subtitle")).split(" - ").next().unwrap_or("").to_string(),
            duration: hit["more_info"]["duration"].as_str().and_then(|d| d.parse().ok()),
            plain: (!plain.trim().is_empty()).then_some(plain),
            source: "JioSaavn",
            ..Default::default()
        }])
    }

    async fn ovh(&self, song: &str, artist: &str) -> AppResult<Vec<Candidate>> {
        let url = format!("{}/v1/{}/{}", self.endpoints.ovh, urlencode(artist), urlencode(song));
        let found = self.json(&url, &[], "lyrics.ovh").await?;
        let plain = text(&found, "lyrics");
        Ok(if plain.trim().is_empty() {
            Vec::new()
        } else {
            vec![Candidate { track: song.into(), artist: artist.into(), plain: Some(plain), source: "lyrics.ovh", ..Default::default() }]
        })
    }

    /// `None` means none of the sources has lyrics for this song.
    pub async fn find(&self, query: &LyricsQuery) -> AppResult<Option<Lyrics>> {
        let (artist, song) = identify(query);
        if song.is_empty() {
            return Ok(None);
        }
        let key = format!("{}|{}|{}", normalize(&artist), normalize(&song), query.duration_seconds.round());
        if let Some(hit) = self.cache.lock().unwrap().get(&key) {
            return Ok(hit.clone());
        }
        // Everyone the song might be credited to, for matching.
        let artists = format!("{}, {}", query.artist, artist);
        let duration = query.duration_seconds;
        let mut errors = Vec::new();
        let mut candidates = Vec::new();
        let collect = |result: AppResult<Vec<Candidate>>, candidates: &mut Vec<Candidate>, errors: &mut Vec<AppError>| match result {
            Ok(found) => candidates.extend(found),
            Err(e) => errors.push(e),
        };

        // Timed sources first, side by side.
        let exact = [("track_name", song.as_str()), ("artist_name", artist.as_str())];
        let (lrclib, netease) = tokio::join!(self.lrclib(&exact), self.netease(&song, &artist));
        collect(lrclib, &mut candidates, &mut errors);
        collect(netease, &mut candidates, &mut errors);
        let synced = |c: &[Candidate]| c.iter().filter(|c| c.synced.is_some() || c.instrumental).cloned().collect::<Vec<_>>();
        let mut best = choose(&synced(&candidates), &song, &artists, duration, MAX_DURATION_DELTA);
        if best.is_none() {
            // Looser: artist and song as one query catches different spellings.
            collect(self.lrclib(&[("q", &format!("{artist} {song}"))]).await, &mut candidates, &mut errors);
            best = choose(&synced(&candidates), &song, &artists, duration, MAX_DURATION_DELTA);
        }

        let found = if let Some((c, delta)) = best {
            Some(Lyrics {
                lines: c.synced.as_deref().map(parse_lrc).unwrap_or_default(),
                plain: Vec::new(),
                synced: c.synced.is_some(),
                instrumental: c.instrumental,
                track: c.track,
                artist: c.artist,
                source: c.source.into(),
                duration_delta: delta,
            })
        } else {
            // Plain lyrics: what the timed sources had, then the plain-only ones.
            let plain = |c: &[Candidate]| c.iter().filter(|c| c.plain.is_some()).cloned().collect::<Vec<_>>();
            let mut best = choose(&plain(&candidates), &song, &artists, duration, PLAIN_DURATION_DELTA);
            if best.is_none() {
                let (saavn, ovh) = tokio::join!(self.saavn(&song, &artist), self.ovh(&song, &artist));
                collect(saavn, &mut candidates, &mut errors);
                collect(ovh, &mut candidates, &mut errors);
                best = choose(&plain(&candidates), &song, &artists, duration, PLAIN_DURATION_DELTA);
            }
            best.map(|(c, delta)| Lyrics {
                lines: Vec::new(),
                plain: c.plain.as_deref().unwrap_or("").lines().map(|l| l.trim().to_string()).collect(),
                synced: false,
                instrumental: false,
                track: c.track,
                artist: c.artist,
                source: c.source.into(),
                duration_delta: delta,
            })
        };
        // If every source failed, that's an outage, not a song without lyrics.
        if found.is_none() && !errors.is_empty() && candidates.is_empty() && errors.len() >= 4 {
            return Err(errors.remove(0));
        }
        let mut cache = self.cache.lock().unwrap();
        if cache.len() >= CACHE_LIMIT {
            cache.clear();
        }
        // Don't remember a miss caused by a source being down: it may come back.
        if found.is_some() || errors.is_empty() {
            cache.insert(key, found.clone());
        }
        Ok(found)
    }
}

fn text(value: &Value, key: &str) -> String {
    value.get(key).and_then(Value::as_str).unwrap_or("").to_string()
}

fn urlencode(text: &str) -> String {
    url::form_urlencoded::byte_serialize(text.as_bytes()).collect::<String>().replace('+', "%20")
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::services::spotify::test_support::block_on;
    use std::io::{Read, Write};
    use std::net::TcpListener;
    use std::sync::Arc;

    /// A local server that answers by path, and records every request it gets.
    fn router(routes: Vec<(&'static str, u16, String)>) -> (String, Arc<Mutex<Vec<String>>>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let seen = Arc::new(Mutex::new(Vec::new()));
        let log = seen.clone();
        std::thread::spawn(move || {
            for stream in listener.incoming() {
                let Ok(mut stream) = stream else { continue };
                let mut buf = [0u8; 8192];
                let n = stream.read(&mut buf).unwrap_or(0);
                let request = String::from_utf8_lossy(&buf[..n]).to_string();
                let line = request.lines().next().unwrap_or("").to_string();
                log.lock().unwrap().push(line.clone());
                let (status, body) = routes
                    .iter()
                    .find(|(needle, _, _)| line.contains(needle))
                    .map(|(_, s, b)| (*s, b.clone()))
                    .unwrap_or((404, String::new()));
                let _ = write!(stream, "HTTP/1.1 {status} X\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len());
            }
        });
        (base, seen)
    }

    fn service(base: &str) -> LyricsService {
        LyricsService::new(Endpoints { lrclib: base.into(), netease: base.into(), saavn: base.into(), ovh: base.into() })
    }

    fn query(title: &str, artist: &str, duration: f64, source: Source) -> LyricsQuery {
        LyricsQuery { title: title.into(), artist: artist.into(), duration_seconds: duration, source }
    }

    #[test]
    fn parses_lrc_stamps_repeats_offsets_breaks_and_drops_credits() {
        let lines = parse_lrc("[ar:Adele]\n[offset:+500]\n[00:00.00] 作词 : Someone\n[00:01.50]Hello\n[00:10.00][00:30:25]It's me\n[00:20.00]\nnot a lyric");
        let times: Vec<f64> = lines.iter().map(|l| l.time).collect();
        assert_eq!(times, vec![1.0, 9.5, 19.5, 29.75]);
        assert_eq!(lines[1].text, "It's me");
        assert_eq!(lines[2].text, "", "an empty stamped line is an instrumental break");
    }

    #[test]
    fn titles_lose_upload_noise_but_keep_the_song() {
        assert_eq!(clean_title("Adele - Hello (Official Music Video)"), "Adele - Hello");
        assert_eq!(clean_title("Song [4K] | Album Name"), "Song");
        assert_eq!(clean_title("Yesterday - Remastered 2009"), "Yesterday");
        assert_eq!(clean_title("Stay (feat. Justin Bieber)"), "Stay");
        assert_eq!(clean_title("Despacito ft. Daddy Yankee"), "Despacito");
        assert!(same_song("Bardaasht (From \"Humraaz\")", "Bardaasht"));
        assert!(same_song("Tum Hi Ho - From \"Aashiqui 2\"", "Tum Hi Ho"));
        assert!(!same_song("Tum Hi Ho", "Tum Hi Ho Bandhu"), "another song that starts the same");
        assert!(!same_song("Hello", "Hello (Live)"), "a live take is timed differently");
        assert!(same_song("Kesariya (Lofi Flip)", "Kesariya - Lofi"), "the same kind of take matches");
    }

    #[test]
    fn youtube_items_are_split_into_artist_and_song() {
        assert_eq!(identify(&query("Adele - Hello (Official Music Video)", "Adele", 367.0, Source::Youtube)), ("Adele".into(), "Hello".into()));
        assert_eq!(identify(&query("Blinding Lights (Official Video)", "TheWeekndVEVO", 0.0, Source::Youtube)), ("TheWeeknd".into(), "Blinding Lights".into()));
        assert_eq!(identify(&query("Levitating", "Dua Lipa - Topic", 0.0, Source::Youtube)), ("Dua Lipa".into(), "Levitating".into()));
    }

    #[test]
    fn a_namesake_by_another_artist_is_not_the_song() {
        // The real case: NetEase's "Humko Tumse Pyar Hai" is a different song by Abhijeet.
        let other = Candidate { track: "Humko Tumse Pyar Hai".into(), artist: "Abhijeet".into(), duration: Some(308.0), synced: Some("[00:01.00]x".into()), ..Default::default() };
        assert!(choose(&[other.clone()], "Humko Tumse Pyar Hai", "Kumar Sanu, Alka Yagnik", 336.0, MAX_DURATION_DELTA).is_none());
        // The same length to within two seconds is the same recording, credited differently.
        assert!(choose(&[other], "Humko Tumse Pyar Hai", "Kumar Sanu", 307.0, MAX_DURATION_DELTA).is_some());
    }

    const LRCLIB_HELLO: &str = r#"[
        {"trackName":"Hello (Live)","artistName":"Adele","duration":310,"syncedLyrics":"[00:01.00]live"},
        {"trackName":"Hello","artistName":"Adele","duration":296,"syncedLyrics":"[00:02.00]Hello\n[00:04.00]It's me"}
    ]"#;

    #[test]
    fn lrclib_wins_when_it_has_the_song_and_the_length_gap_is_reported() {
        let (base, log) = router(vec![("/api/search?track_name", 200, LRCLIB_HELLO.into()), ("/api/search/get", 200, r#"{"result":{"songs":[]}}"#.into())]);
        let found = block_on(service(&base).find(&query("Adele - Hello (Official Music Video)", "Adele", 367.0, Source::Youtube))).unwrap().unwrap();
        assert_eq!((found.source.as_str(), found.lines.len(), found.synced), ("LRCLIB", 2, true));
        assert_eq!(found.duration_delta, Some(71.0));
        assert!(log.lock().unwrap().iter().any(|l| l.starts_with("GET /api/search?track_name=Hello&artist_name=Adele")));
    }

    #[test]
    fn netease_fills_in_when_lrclib_is_down() {
        let (base, _) = router(vec![
            ("/api/search/get", 200, r#"{"result":{"songs":[{"id":42,"name":"Tum Hi Ho","duration":262000,"artists":[{"name":"Arijit Singh"}]}]}}"#.into()),
            ("/api/song/lyric", 200, r#"{"lrc":{"lyric":"[00:00.00] 作曲 : Mithoon\n[01:03.54]Meri aashiqui\n[01:08.00]Ab tum hi ho\n[01:12.00]Hum tere bin"}}"#.into()),
            ("/api/search?", 503, String::new()),
        ]);
        let found = block_on(service(&base).find(&query("Tum Hi Ho", "Arijit Singh, Mithoon", 262.0, Source::Spotify))).unwrap().unwrap();
        assert_eq!(found.source, "NetEase Cloud Music");
        assert_eq!(found.lines.len(), 3, "the credit line is dropped");
        assert_eq!(found.duration_delta, Some(0.0));
    }

    #[test]
    fn plain_lyrics_from_jiosaavn_when_nothing_is_timed() {
        let (base, _) = router(vec![
            ("/api/search", 200, "[]".into()),
            ("/api/search/get", 200, r#"{"result":{"songs":[]}}"#.into()),
            ("search.getResults", 200, r#"{"results":[{"id":"abc","title":"Pyar Kiya To Nibhana","subtitle":"Anuradha Paudwal, Udit Narayan - Major Saab","more_info":{"has_lyrics":"true","duration":"307","music":"Anand Raj Anand"}}]}"#.into()),
            ("lyrics.getLyrics", 200, r#"{"lyrics":"Kehta Hai Pal Pal Tumse<br>Ho Ke Dil Ye Deewana"}"#.into()),
        ]);
        let found = block_on(service(&base).find(&query("Pyar Kiya To Nibhana", "Anuradha Paudwal, Udit Narayan", 307.0, Source::Spotify))).unwrap().unwrap();
        assert_eq!((found.synced, found.source.as_str()), (false, "JioSaavn"));
        assert_eq!(found.plain, vec!["Kehta Hai Pal Pal Tumse", "Ho Ke Dil Ye Deewana"]);
    }

    #[test]
    fn nothing_anywhere_is_none_and_is_remembered() {
        let (base, log) = router(vec![
            ("/api/search", 200, "[]".into()),
            ("/api/search/get", 200, r#"{"result":{"songs":[]}}"#.into()),
            ("search.getResults", 200, r#"{"results":[]}"#.into()),
        ]);
        let lyrics = service(&base);
        let q = query("Unknown Song", "Nobody", 200.0, Source::Spotify);
        assert_eq!(block_on(lyrics.find(&q)).unwrap(), None);
        let asked = log.lock().unwrap().len();
        assert_eq!(block_on(lyrics.find(&q)).unwrap(), None);
        assert_eq!(log.lock().unwrap().len(), asked, "the second lookup comes from the cache");
    }

    /// Against the real services. Run by hand: `cargo test real_sources -- --ignored --nocapture`.
    #[test]
    #[ignore]
    fn real_sources() {
        let lyrics = LyricsService::new(Endpoints::default());
        for (title, artist, duration) in [
            ("Tum Hi Ho", "Arijit Singh, Mithoon", 262.0),
            ("Kesariya (From \"Brahmastra\")", "Pritam, Arijit Singh, Amitabh Bhattacharya", 268.0),
            ("Pyar Kiya To Nibhana", "Anuradha Paudwal, Udit Narayan", 307.0),
            ("Humko Tumse Pyar Hai", "Kumar Sanu, Alka Yagnik", 336.0),
            ("Bin Tere Sanam (From \"Yaara Dildara\")", "Udit Narayan, Kavita Krishnamurthy", 270.0),
            ("Hello", "Adele", 295.0),
        ] {
            let found = block_on(lyrics.find(&query(title, artist, duration, Source::Spotify)));
            match found {
                Ok(Some(l)) => println!(
                    "{title}: {} from {} ({} \"{}\" by {}), delta {:?}",
                    if l.synced { format!("{} timed lines", l.lines.len()) } else { format!("{} plain lines", l.plain.len()) },
                    l.source,
                    "matched",
                    l.track,
                    l.artist,
                    l.duration_delta
                ),
                Ok(None) => println!("{title}: none"),
                Err(e) => println!("{title}: error {}", e.message),
            }
        }
    }

    #[test]
    fn every_source_down_is_an_error_and_isnt_cached() {
        let (base, log) = router(vec![("/", 503, String::new())]);
        let lyrics = service(&base);
        let q = query("Song", "A", 200.0, Source::Spotify);
        assert_eq!(block_on(lyrics.find(&q)).unwrap_err().code, "lyrics_unavailable");
        let asked = log.lock().unwrap().len();
        let _ = block_on(lyrics.find(&q));
        assert!(log.lock().unwrap().len() > asked, "an outage is asked about again");
    }
}
