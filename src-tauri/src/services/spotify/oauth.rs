//! Authorization Code with PKCE over a loopback redirect. There is no client secret
//! anywhere: PKCE exists for public clients like this one.

use super::{Endpoints, SpotifyService};
use crate::error::{AppError, AppResult};
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::io::{ErrorKind, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};
use url::Url;

/// Spotify rejects "localhost" and requires a loopback IP literal. The port is
/// fixed so that the URI can be registered exactly in the Spotify dashboard.
pub const REDIRECT_PORT: u16 = 47823;
pub const REDIRECT_URI: &str = "http://127.0.0.1:47823/callback";
const LOGIN_TIMEOUT: Duration = Duration::from_secs(300);

/// The minimum for this feature set: read and control playback, list playlists, and
/// play inside SIDEPLAY, which the Web Playback SDK allows only with `streaming`,
/// `user-read-email` and `user-read-private`.
pub const SCOPES: &str = "user-read-playback-state user-modify-playback-state playlist-read-private playlist-read-collaborative streaming user-read-email user-read-private user-library-read";

#[derive(Debug, Deserialize)]
pub struct Tokens {
    pub access_token: String,
    pub expires_in: u64,
    pub refresh_token: Option<String>,
}

fn random_url_safe(bytes: usize) -> AppResult<String> {
    let mut buffer = vec![0u8; bytes];
    getrandom::fill(&mut buffer).map_err(|e| AppError::new("native", format!("Secure random numbers are unavailable: {e}")))?;
    Ok(URL_SAFE_NO_PAD.encode(buffer))
}

pub fn code_challenge(verifier: &str) -> String {
    URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()))
}

pub fn authorize_url(endpoints: &Endpoints, client_id: &str, state: &str, challenge: &str) -> AppResult<Url> {
    let mut url = Url::parse(&format!("{}/authorize", endpoints.accounts))
        .map_err(|e| AppError::new("native", e.to_string()))?;
    url.query_pairs_mut()
        .append_pair("response_type", "code")
        .append_pair("client_id", client_id)
        .append_pair("scope", SCOPES)
        .append_pair("redirect_uri", REDIRECT_URI)
        .append_pair("state", state)
        .append_pair("code_challenge_method", "S256")
        .append_pair("code_challenge", challenge);
    Ok(url)
}

#[derive(Debug, PartialEq)]
pub enum Callback {
    /// Not the redirect (a favicon request, for example). Keep waiting.
    Ignore,
    Code(String),
    Failed(AppError),
}

/// Interprets one request to the loopback listener. A wrong `state` ends the
/// attempt, because it means the request did not come from the login we started.
pub fn interpret_callback(request_target: &str, expected_state: &str) -> Callback {
    let Ok(url) = Url::parse(&format!("http://127.0.0.1{request_target}")) else {
        return Callback::Ignore;
    };
    if url.path() != "/callback" {
        return Callback::Ignore;
    }
    let param = |name: &str| url.query_pairs().find(|(k, _)| k == name).map(|(_, v)| v.into_owned());
    if param("state").as_deref() != Some(expected_state) {
        return Callback::Failed(AppError::new(
            "spotify_state_mismatch",
            "The login response did not match the login that was started, so it was rejected. Try connecting again.",
        ));
    }
    if let Some(error) = param("error") {
        return Callback::Failed(if error == "access_denied" {
            AppError::new("spotify_denied", "Access wasn't granted on the Spotify page.")
        } else {
            AppError::new("spotify_oauth", format!("Spotify reported a login error: {error}"))
        });
    }
    match param("code") {
        Some(code) if !code.is_empty() => Callback::Code(code),
        _ => Callback::Failed(AppError::new("spotify_oauth", "Spotify's response had no authorization code.")),
    }
}

fn respond(stream: &mut TcpStream, status: &str, heading: &str, detail: &str) {
    let body = format!(
        "<!doctype html><meta charset=utf-8><title>SIDEPLAY</title><body style=\"font:15px 'Segoe UI',sans-serif;background:#121317;color:#e8e8ee;display:grid;place-content:center;height:90vh;text-align:center\"><h2 style=\"margin:0 0 8px\">{heading}</h2><p style=\"margin:0;color:#9a9aa8\">{detail}</p></body>"
    );
    let response = format!(
        "HTTP/1.1 {status}\r\nContent-Type: text/html; charset=utf-8\r\nContent-Security-Policy: default-src 'none'; style-src 'unsafe-inline'\r\nCache-Control: no-store\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
    let _ = stream.write_all(response.as_bytes());
}

/// Blocks until the redirect arrives. Binds to loopback only, so nothing on the
/// network can reach it, and it exists only while a login is in progress.
fn await_callback(listener: TcpListener, state: &str, cancel: &AtomicBool) -> AppResult<String> {
    listener.set_nonblocking(true).map_err(|e| AppError::new("native", e.to_string()))?;
    let deadline = Instant::now() + LOGIN_TIMEOUT;
    loop {
        if cancel.load(Ordering::SeqCst) {
            return Err(AppError::new("spotify_cancelled", "Connecting was cancelled."));
        }
        if Instant::now() > deadline {
            return Err(AppError::new("spotify_timeout", "The login wasn't finished in time. Try connecting again."));
        }
        let mut stream = match listener.accept() {
            Ok((stream, _)) => stream,
            Err(e) if e.kind() == ErrorKind::WouldBlock => {
                std::thread::sleep(Duration::from_millis(100));
                continue;
            }
            Err(e) => return Err(AppError::new("native", e.to_string())),
        };
        let _ = stream.set_nonblocking(false);
        let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));
        let mut buffer = [0u8; 8192];
        let n = stream.read(&mut buffer).unwrap_or(0);
        let text = String::from_utf8_lossy(&buffer[..n]);
        let mut parts = text.lines().next().unwrap_or("").split_whitespace();
        let target = match (parts.next(), parts.next()) {
            (Some("GET"), Some(target)) => target,
            _ => {
                respond(&mut stream, "405 Method Not Allowed", "Not supported", "");
                continue;
            }
        };
        match interpret_callback(target, state) {
            Callback::Ignore => respond(&mut stream, "404 Not Found", "Not found", ""),
            Callback::Code(code) => {
                respond(&mut stream, "200 OK", "SIDEPLAY is connected", "You can close this tab.");
                return Ok(code);
            }
            Callback::Failed(error) => {
                respond(&mut stream, "400 Bad Request", "Couldn't connect", "Return to SIDEPLAY for details.");
                return Err(error);
            }
        }
    }
}

/// Maps a failed call to the token endpoint. `invalid_grant` on a refresh means
/// the login was revoked; everything else leaves the stored login in place.
fn token_error(status: u16, body: &str, refreshing: bool) -> AppError {
    #[derive(Deserialize)]
    struct OAuthError {
        error: Option<String>,
        error_description: Option<String>,
    }
    let parsed: Option<OAuthError> = serde_json::from_str(body).ok();
    let kind = parsed.as_ref().and_then(|p| p.error.clone()).unwrap_or_default();
    let detail = parsed.and_then(|p| p.error_description).unwrap_or_else(|| format!("HTTP {status}"));
    if refreshing && kind == "invalid_grant" {
        return AppError::new("spotify_auth_revoked", "Your Spotify login is no longer valid. Please reconnect.");
    }
    if kind == "invalid_client" {
        return AppError::new("spotify_invalid_client", "Spotify doesn't recognize this Client ID. Check it in Settings.");
    }
    AppError::new("spotify_oauth", format!("Spotify refused the login: {detail}"))
}

pub fn network_error(e: &reqwest::Error) -> AppError {
    log::warn!("spotify request failed: {}", e.without_url_ref());
    AppError::new("network", "Couldn't reach Spotify. Check your connection and try again.")
}

trait WithoutUrl {
    fn without_url_ref(&self) -> String;
}

impl WithoutUrl for reqwest::Error {
    /// Request URLs can carry authorization data, so they stay out of the logs.
    fn without_url_ref(&self) -> String {
        if self.is_timeout() {
            "timed out".to_string()
        } else if self.is_connect() {
            "connection failed".to_string()
        } else {
            "request error".to_string()
        }
    }
}

async fn post_token(http: &reqwest::Client, endpoints: &Endpoints, form: &[(&str, &str)], refreshing: bool) -> AppResult<Tokens> {
    let response = http
        .post(format!("{}/api/token", endpoints.accounts))
        .form(form)
        .send()
        .await
        .map_err(|e| network_error(&e))?;
    let status = response.status().as_u16();
    let body = response.text().await.map_err(|e| network_error(&e))?;
    if !(200..300).contains(&status) {
        return Err(token_error(status, &body, refreshing));
    }
    serde_json::from_str(&body).map_err(|_| AppError::new("spotify_oauth", "Spotify sent an unreadable token response."))
}

pub async fn exchange_code(http: &reqwest::Client, endpoints: &Endpoints, client_id: &str, code: &str, verifier: &str) -> AppResult<Tokens> {
    let form = [
        ("grant_type", "authorization_code"),
        ("code", code),
        ("redirect_uri", REDIRECT_URI),
        ("client_id", client_id),
        ("code_verifier", verifier),
    ];
    post_token(http, endpoints, &form, false).await
}

pub async fn refresh(http: &reqwest::Client, endpoints: &Endpoints, client_id: &str, refresh_token: &str) -> AppResult<Tokens> {
    let form = [
        ("grant_type", "refresh_token"),
        ("refresh_token", refresh_token),
        ("client_id", client_id),
    ];
    post_token(http, endpoints, &form, true).await
}

impl SpotifyService {
    /// Runs one complete login. `open` shows the authorization page in the user's
    /// browser, which is what keeps their Spotify password out of this app.
    pub async fn connect(&self, open: impl FnOnce(&Url) -> AppResult<()>) -> AppResult<()> {
        let client_id = self.client_id()?;
        let cancel = Arc::new(AtomicBool::new(false));
        {
            let mut slot = self.connect_cancel.lock().unwrap();
            if slot.is_some() {
                return Err(AppError::new("spotify_busy", "A login is already in progress."));
            }
            *slot = Some(cancel.clone());
        }
        let result = self.run_login(&client_id, cancel, open).await;
        *self.connect_cancel.lock().unwrap() = None;
        result
    }

    async fn run_login(&self, client_id: &str, cancel: Arc<AtomicBool>, open: impl FnOnce(&Url) -> AppResult<()>) -> AppResult<()> {
        let verifier = random_url_safe(64)?;
        let state = random_url_safe(24)?;
        let url = authorize_url(&self.endpoints, client_id, &state, &code_challenge(&verifier))?;
        let listener = TcpListener::bind(("127.0.0.1", REDIRECT_PORT)).map_err(|_| {
            AppError::new(
                "spotify_port_busy",
                format!("Port {REDIRECT_PORT} is in use by another program, so the login can't finish. Close it and try again."),
            )
        })?;
        open(&url)?;
        let code = tauri::async_runtime::spawn_blocking(move || await_callback(listener, &state, &cancel))
            .await
            .map_err(|e| AppError::new("native", e.to_string()))??;
        let tokens = exchange_code(&self.http, &self.endpoints, client_id, &code, &verifier).await?;
        self.install_tokens(tokens).await?;
        // A failed profile lookup isn't a failed login; the name is only decoration.
        if let Err(e) = self.refresh_profile().await {
            log::warn!("profile lookup failed: {}", e.code);
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::super::test_support::*;
    use super::*;

    #[test]
    fn challenge_matches_rfc7636_example() {
        // Test vector from RFC 7636, appendix B.
        assert_eq!(code_challenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"), "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM");
    }

    #[test]
    fn verifier_meets_length_rules_and_is_unique() {
        let a = random_url_safe(64).unwrap();
        assert!((43..=128).contains(&a.len()));
        assert_ne!(a, random_url_safe(64).unwrap());
    }

    #[test]
    fn authorize_url_has_pkce_and_no_secret() {
        let url = authorize_url(&Endpoints::default(), "cid", "st", "chal").unwrap();
        let q: std::collections::HashMap<_, _> = url.query_pairs().into_owned().collect();
        assert_eq!(url.host_str(), Some("accounts.spotify.com"));
        assert_eq!(q["response_type"], "code");
        assert_eq!(q["code_challenge_method"], "S256");
        assert_eq!(q["code_challenge"], "chal");
        assert_eq!(q["state"], "st");
        assert_eq!(q["redirect_uri"], "http://127.0.0.1:47823/callback");
        assert!(!q.contains_key("client_secret"));
    }

    #[test]
    fn callback_accepts_only_the_matching_state() {
        assert_eq!(interpret_callback("/callback?code=abc&state=s1", "s1"), Callback::Code("abc".into()));
        for target in ["/callback?code=abc&state=other", "/callback?code=abc"] {
            let Callback::Failed(e) = interpret_callback(target, "s1") else { panic!() };
            assert_eq!(e.code, "spotify_state_mismatch");
        }
    }

    #[test]
    fn callback_reports_denial_and_errors() {
        let Callback::Failed(e) = interpret_callback("/callback?error=access_denied&state=s", "s") else { panic!() };
        assert_eq!(e.code, "spotify_denied");
        let Callback::Failed(e) = interpret_callback("/callback?error=server_error&state=s", "s") else { panic!() };
        assert_eq!(e.code, "spotify_oauth");
        let Callback::Failed(e) = interpret_callback("/callback?state=s", "s") else { panic!() };
        assert_eq!(e.code, "spotify_oauth");
    }

    #[test]
    fn unrelated_requests_are_ignored() {
        assert_eq!(interpret_callback("/favicon.ico", "s"), Callback::Ignore);
        assert_eq!(interpret_callback("/", "s"), Callback::Ignore);
    }

    #[test]
    fn listener_rejects_forged_state_over_real_socket() {
        let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let port = listener.local_addr().unwrap().port();
        let cancel = AtomicBool::new(false);
        let client = std::thread::spawn(move || {
            let mut favicon = TcpStream::connect(("127.0.0.1", port)).unwrap();
            favicon.write_all(b"GET /favicon.ico HTTP/1.1\r\n\r\n").unwrap();
            let mut text = String::new();
            favicon.read_to_string(&mut text).unwrap();
            assert!(text.starts_with("HTTP/1.1 404"));
            let mut forged = TcpStream::connect(("127.0.0.1", port)).unwrap();
            forged.write_all(b"GET /callback?code=evil&state=forged HTTP/1.1\r\n\r\n").unwrap();
            let mut text = String::new();
            forged.read_to_string(&mut text).unwrap();
            assert!(text.starts_with("HTTP/1.1 400"));
        });
        let err = await_callback(listener, "real-state", &cancel).unwrap_err();
        client.join().unwrap();
        assert_eq!(err.code, "spotify_state_mismatch");
    }

    #[test]
    fn listener_stops_when_cancelled() {
        let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let cancel = AtomicBool::new(true);
        assert_eq!(await_callback(listener, "s", &cancel).unwrap_err().code, "spotify_cancelled");
    }

    #[test]
    fn exchange_sends_verifier_not_secret() {
        let (base, log) = mock_server(vec![canned(200, r#"{"access_token":"a","expires_in":3600,"refresh_token":"r"}"#)]);
        let endpoints = Endpoints { accounts: base, api: String::new() };
        let tokens = block_on(exchange_code(&reqwest::Client::new(), &endpoints, "cid", "the-code", "the-verifier")).unwrap();
        assert_eq!(tokens.refresh_token.as_deref(), Some("r"));
        let request = log.lock().unwrap()[0].clone();
        assert!(request.contains("code_verifier=the-verifier"));
        assert!(request.contains("grant_type=authorization_code"));
        assert!(!request.to_lowercase().contains("client_secret"));
        assert!(!request.to_lowercase().contains("authorization: basic"));
    }

    #[test]
    fn bad_client_id_has_a_clear_error() {
        let (base, _) = mock_server(vec![canned(400, r#"{"error":"invalid_client","error_description":"Invalid client"}"#)]);
        let endpoints = Endpoints { accounts: base, api: String::new() };
        let err = block_on(exchange_code(&reqwest::Client::new(), &endpoints, "cid", "c", "v")).unwrap_err();
        assert_eq!(err.code, "spotify_invalid_client");
    }

    #[test]
    fn garbage_token_response_is_an_error() {
        let (base, _) = mock_server(vec![canned(200, "<html>")]);
        let endpoints = Endpoints { accounts: base, api: String::new() };
        let err = block_on(exchange_code(&reqwest::Client::new(), &endpoints, "cid", "c", "v")).unwrap_err();
        assert_eq!(err.code, "spotify_oauth");
    }
}
