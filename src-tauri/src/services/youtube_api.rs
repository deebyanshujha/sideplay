//! Optional YouTube Data API v3 search. The user supplies their own API key, kept in
//! Windows Credential Manager. Without a key, SIDEPLAY offers pasted links and a
//! search in the default browser. Results are always YouTube's own, never made up.
//!
//! Quota: search.list costs 1 unit from its own default allowance of 100 calls a day.
//! videos.list (durations, popular videos) costs 1 unit from the shared 10,000.

use crate::error::{AppError, AppResult};
use crate::persistence::{credentials, VideoItem};
use serde_json::Value;
use std::time::Duration;

const CREDENTIAL_TARGET: &str = "SIDEPLAY/youtube/api-key";

pub struct YoutubeApi {
    http: reqwest::Client,
    base: String,
}

fn text(value: &Value, pointer: &str) -> String {
    value.pointer(pointer).and_then(Value::as_str).unwrap_or("").to_string()
}

/// Search snippets come HTML-escaped, so `&amp;` and `&#39;` are decoded here.
pub fn decode_entities(input: &str) -> String {
    input
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&#039;", "'")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&amp;", "&")
}

/// Parses ISO 8601 durations such as `PT1H2M3S` or `PT45S`. Live streams use `P0D`.
pub fn parse_duration(iso: &str) -> Option<u32> {
    let rest = iso.strip_prefix('P')?;
    let mut total: u32 = 0;
    let mut number = String::new();
    let mut in_time = false;
    for c in rest.chars() {
        match c {
            'T' => in_time = true,
            '0'..='9' => number.push(c),
            unit => {
                let n: u32 = number.parse().ok()?;
                number.clear();
                total += n * match (unit, in_time) {
                    ('D', false) => 86_400,
                    ('H', true) => 3_600,
                    ('M', true) => 60,
                    ('S', true) => 1,
                    _ => return None,
                };
            }
        }
    }
    (total > 0).then_some(total)
}

fn thumbnail(snippet: &Value) -> Option<String> {
    ["medium", "high", "default"]
        .iter()
        .find_map(|size| snippet.pointer(&format!("/thumbnails/{size}/url")).and_then(Value::as_str))
        .map(str::to_string)
}

fn api_error(status: u16, body: &str) -> AppError {
    let parsed: Value = serde_json::from_str(body).unwrap_or(Value::Null);
    let reason = text(&parsed, "/error/errors/0/reason");
    let message = text(&parsed, "/error/message");
    match (status, reason.as_str()) {
        (403, "quotaExceeded") | (403, "dailyLimitExceeded") | (429, _) => AppError::new(
            "youtube_quota",
            "Today's YouTube search quota is used up. It resets at midnight Pacific time. Pasting links still works.",
        ),
        (400, "keyInvalid") | (400, "badRequest") if message.to_lowercase().contains("api key") => {
            AppError::new("youtube_key_invalid", "YouTube didn't accept this API key. Check it in Settings.")
        }
        (403, "accessNotConfigured") | (403, "SERVICE_DISABLED") => AppError::new(
            "youtube_api_disabled",
            "The YouTube Data API v3 isn't enabled for this key's project. Enable it in Google Cloud Console.",
        ),
        (403, _) => AppError::new("youtube_forbidden", format!("YouTube refused the request: {message}")),
        _ => AppError::new("youtube_api", format!("YouTube search returned an error ({status}).")),
    }
}

impl YoutubeApi {
    pub fn new(base: &str) -> Self {
        Self {
            http: reqwest::Client::builder().timeout(Duration::from_secs(12)).build().expect("HTTP client builds"),
            base: base.trim_end_matches('/').to_string(),
        }
    }

    fn key() -> AppResult<String> {
        credentials::read(CREDENTIAL_TARGET)?.ok_or_else(|| {
            AppError::new("youtube_no_key", "Add a YouTube Data API key in Settings to search inside SIDEPLAY.")
        })
    }

    pub fn has_key() -> bool {
        matches!(credentials::read(CREDENTIAL_TARGET), Ok(Some(_)))
    }

    pub fn clear_key() -> AppResult<()> {
        credentials::delete(CREDENTIAL_TARGET)
    }

    async fn get(&self, key: &str, path: &str, params: &[(&str, String)]) -> AppResult<Value> {
        let response = self
            .http
            .get(format!("{}{path}", self.base))
            .query(params)
            .query(&[("key", key)])
            .send()
            .await
            .map_err(|_| AppError::new("network", "Couldn't reach YouTube. Check your connection."))?;
        let status = response.status().as_u16();
        let body = response.text().await.map_err(|_| AppError::new("network", "Couldn't reach YouTube."))?;
        if !(200..300).contains(&status) {
            return Err(api_error(status, &body));
        }
        serde_json::from_str(&body).map_err(|_| AppError::new("youtube_api", "YouTube sent an unreadable response."))
    }

    /// Fetches details for up to 50 videos in one 1-unit call.
    async fn videos(&self, key: &str, params: &[(&str, String)]) -> AppResult<Vec<VideoItem>> {
        let mut all = vec![("part", "snippet,contentDetails".to_string())];
        all.extend(params.iter().cloned());
        let value = self.get(key, "/videos", &all).await?;
        Ok(value
            .get("items")
            .and_then(Value::as_array)
            .map(|items| {
                items
                    .iter()
                    .filter_map(|item| {
                        Some(VideoItem {
                            id: item.get("id")?.as_str()?.to_string(),
                            title: decode_entities(&text(item, "/snippet/title")),
                            channel: decode_entities(&text(item, "/snippet/channelTitle")),
                            thumbnail: item.get("snippet").and_then(thumbnail),
                            duration_seconds: parse_duration(&text(item, "/contentDetails/duration")),
                        })
                    })
                    .collect()
            })
            .unwrap_or_default())
    }

    /// Checks a key with the cheapest call there is before storing it.
    pub async fn set_key(&self, key: &str) -> AppResult<()> {
        let key = key.trim();
        if key.len() < 20 || key.len() > 100 || !key.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_') {
            return Err(AppError::new("youtube_key_invalid", "That doesn't look like a Google API key."));
        }
        self.videos(key, &[("chart", "mostPopular".into()), ("maxResults", "1".into())]).await?;
        credentials::store(CREDENTIAL_TARGET, key)
    }

    pub async fn search(&self, query: &str) -> AppResult<Vec<VideoItem>> {
        let key = Self::key()?;
        let query = query.trim();
        if query.is_empty() {
            return Ok(Vec::new());
        }
        let found = self
            .get(
                &key,
                "/search",
                &[
                    ("part", "snippet".into()),
                    ("type", "video".into()),
                    // Only videos that can actually play inside SIDEPLAY.
                    ("videoEmbeddable", "true".into()),
                    ("maxResults", "16".into()),
                    ("q", query.to_string()),
                ],
            )
            .await?;
        let ids: Vec<String> = found
            .get("items")
            .and_then(Value::as_array)
            .map(|items| items.iter().filter_map(|i| i.pointer("/id/videoId")?.as_str().map(str::to_string)).collect())
            .unwrap_or_default();
        if ids.is_empty() {
            return Ok(Vec::new());
        }
        // A second call adds durations, keeping the search order.
        let detailed = self.videos(&key, &[("id", ids.join(","))]).await?;
        Ok(ids.iter().filter_map(|id| detailed.iter().find(|v| &v.id == id).cloned()).collect())
    }

    pub async fn popular(&self) -> AppResult<Vec<VideoItem>> {
        let key = Self::key()?;
        self.videos(&key, &[("chart", "mostPopular".into()), ("maxResults", "16".into())]).await
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::services::spotify::test_support::{block_on, canned, mock_server};

    #[test]
    fn durations_parse() {
        assert_eq!(parse_duration("PT45S"), Some(45));
        assert_eq!(parse_duration("PT1H2M3S"), Some(3723));
        assert_eq!(parse_duration("PT10M"), Some(600));
        assert_eq!(parse_duration("P1DT1S"), Some(86401));
        assert_eq!(parse_duration("P0D"), None);
        assert_eq!(parse_duration("garbage"), None);
    }

    #[test]
    fn entities_decode() {
        assert_eq!(decode_entities("Rock &amp; Roll &#39;84 &quot;live&quot;"), "Rock & Roll '84 \"live\"");
    }

    #[test]
    fn errors_are_specific() {
        let quota = r#"{"error":{"code":403,"message":"quota","errors":[{"reason":"quotaExceeded"}]}}"#;
        assert_eq!(api_error(403, quota).code, "youtube_quota");
        let key = r#"{"error":{"code":400,"message":"API key not valid. Please pass a valid API key.","errors":[{"reason":"badRequest"}]}}"#;
        assert_eq!(api_error(400, key).code, "youtube_key_invalid");
        let disabled = r#"{"error":{"code":403,"message":"not enabled","errors":[{"reason":"accessNotConfigured"}]}}"#;
        assert_eq!(api_error(403, disabled).code, "youtube_api_disabled");
        assert_eq!(api_error(500, "").code, "youtube_api");
    }

    #[test]
    fn search_keeps_order_and_adds_durations() {
        let search = r#"{"items":[{"id":{"videoId":"bbbbbbbbbbb"}},{"id":{"videoId":"aaaaaaaaaaa"}}]}"#;
        let details = r#"{"items":[
            {"id":"aaaaaaaaaaa","snippet":{"title":"A &amp; B","channelTitle":"Chan","thumbnails":{"medium":{"url":"https://i.ytimg.com/vi/a/mqdefault.jpg"}}},"contentDetails":{"duration":"PT3M2S"}},
            {"id":"bbbbbbbbbbb","snippet":{"title":"B","channelTitle":"Chan","thumbnails":{}},"contentDetails":{"duration":"P0D"}}]}"#;
        let (base, log) = mock_server(vec![canned(200, search), canned(200, details)]);
        let api = YoutubeApi::new(&base);
        let found = block_on(async {
            let key = "AIzaTestKeyTestKeyTestKey".to_string();
            let ids = api.get(&key, "/search", &[("q", "x".into())]).await.unwrap();
            assert!(ids.get("items").is_some());
            api.videos(&key, &[("id", "bbbbbbbbbbb,aaaaaaaaaaa".into())]).await.unwrap()
        });
        assert_eq!(found.len(), 2);
        let a = found.iter().find(|v| v.id == "aaaaaaaaaaa").unwrap();
        assert_eq!(a.title, "A & B");
        assert_eq!(a.duration_seconds, Some(182));
        assert!(log.lock().unwrap()[0].contains("key=AIzaTestKey"));
    }

    #[test]
    fn malformed_keys_are_refused_before_any_request() {
        let api = YoutubeApi::new("http://127.0.0.1:1");
        assert_eq!(block_on(api.set_key("short")).unwrap_err().code, "youtube_key_invalid");
        assert_eq!(block_on(api.set_key("has spaces and is long enough!!")).unwrap_err().code, "youtube_key_invalid");
    }
}
