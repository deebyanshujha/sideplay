//! Spotify account integration. Tokens stay on this side of the IPC boundary: the
//! frontend asks for playback state and actions, and never holds a credential.

pub mod api;
pub mod oauth;

use crate::error::{AppError, AppResult};
use crate::persistence::credentials;
use oauth::Tokens;
use serde::Serialize;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

/// Where version 1 kept the token, before tokens were stored per Client ID.
const LEGACY_TARGET: &str = "SIDEPLAY/spotify/refresh-token";

/// A refresh token only works with the Client ID that obtained it, so each Client ID
/// gets its own entry. Changing the Client ID therefore can never send one app's
/// token to another, which Spotify would reject and SIDEPLAY would treat as revoked.
pub fn credential_target(client_id: &str) -> String {
    format!("{LEGACY_TARGET}/{client_id}")
}

#[derive(Clone)]
pub struct Endpoints {
    pub accounts: String,
    pub api: String,
}

impl Default for Endpoints {
    fn default() -> Self {
        Self {
            accounts: "https://accounts.spotify.com".to_string(),
            api: "https://api.spotify.com/v1".to_string(),
        }
    }
}

/// Where refresh tokens live, one per Client ID. Swappable so tests don't touch
/// the real store.
pub trait TokenVault: Send + Sync {
    fn load(&self, client_id: &str) -> AppResult<Option<String>>;
    fn save(&self, client_id: &str, token: &str) -> AppResult<()>;
    fn clear(&self, client_id: &str) -> AppResult<()>;
}

pub struct WindowsVault;

impl WindowsVault {
    /// Moves a version 1 token to the entry for the Client ID it was saved with.
    pub fn migrate_legacy(client_id: &str) {
        if let Ok(Some(token)) = credentials::read(LEGACY_TARGET) {
            if matches!(credentials::read(&credential_target(client_id)), Ok(None)) && credentials::store(&credential_target(client_id), &token).is_ok() {
                let _ = credentials::delete(LEGACY_TARGET);
            }
        }
    }
}

impl TokenVault for WindowsVault {
    fn load(&self, client_id: &str) -> AppResult<Option<String>> {
        credentials::read(&credential_target(client_id))
    }
    fn save(&self, client_id: &str, token: &str) -> AppResult<()> {
        credentials::store(&credential_target(client_id), token)
    }
    fn clear(&self, client_id: &str) -> AppResult<()> {
        credentials::delete(&credential_target(client_id))
    }
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SpotifyStatus {
    pub client_id_configured: bool,
    pub connected: bool,
    pub connecting: bool,
    pub display_name: Option<String>,
    pub redirect_uri: String,
    /// Set when a stored login stopped working and the user has to reconnect.
    pub needs_reconnect: bool,
}

struct AccessToken {
    value: String,
    expires_at: Instant,
}

pub struct SpotifyService {
    pub(crate) http: reqwest::Client,
    pub(crate) endpoints: Endpoints,
    pub(crate) vault: Box<dyn TokenVault>,
    client_id: Mutex<Option<String>>,
    access: tokio::sync::Mutex<Option<AccessToken>>,
    display_name: Mutex<Option<String>>,
    needs_reconnect: AtomicBool,
    pub(crate) connect_cancel: Mutex<Option<Arc<AtomicBool>>>,
}

pub fn valid_client_id(id: &str) -> bool {
    id.len() == 32 && id.bytes().all(|b| b.is_ascii_hexdigit())
}

impl SpotifyService {
    pub fn new(client_id: Option<String>, endpoints: Endpoints, vault: Box<dyn TokenVault>) -> Self {
        let http = reqwest::Client::builder()
            .timeout(Duration::from_secs(15))
            .connect_timeout(Duration::from_secs(8))
            .build()
            .expect("HTTP client builds");
        Self {
            http,
            endpoints,
            vault,
            client_id: Mutex::new(client_id),
            access: tokio::sync::Mutex::new(None),
            display_name: Mutex::new(None),
            needs_reconnect: AtomicBool::new(false),
            connect_cancel: Mutex::new(None),
        }
    }

    pub fn client_id(&self) -> AppResult<String> {
        self.client_id.lock().unwrap().clone().ok_or_else(|| {
            AppError::new("spotify_not_configured", "Add your Spotify Client ID in Settings to connect an account.")
        })
    }

    pub fn set_client_id(&self, id: Option<String>) {
        let mut current = self.client_id.lock().unwrap();
        if *current != id {
            // A different app means a different login. Forget the cached one.
            self.set_display_name(None);
            if let Ok(mut access) = self.access.try_lock() {
                *access = None;
            }
        }
        *current = id;
    }

    /// The stored refresh token for the configured Client ID, if there is one.
    fn stored_token(&self) -> AppResult<Option<String>> {
        let client_id = self.client_id.lock().unwrap().clone();
        match client_id {
            Some(id) => self.vault.load(&id),
            None => Ok(None),
        }
    }

    pub fn status(&self) -> SpotifyStatus {
        // Read separately: a lock guard in the struct expression would live until
        // its end, and `stored_token` takes the same lock.
        let client_id_configured = self.client_id.lock().unwrap().is_some();
        SpotifyStatus {
            client_id_configured,
            connected: matches!(self.stored_token(), Ok(Some(_))),
            connecting: self.connect_cancel.lock().unwrap().is_some(),
            display_name: self.display_name.lock().unwrap().clone(),
            redirect_uri: oauth::REDIRECT_URI.to_string(),
            needs_reconnect: self.needs_reconnect.load(Ordering::SeqCst),
        }
    }

    /// Saves the login, persisting the refresh token before the access token is used.
    pub(crate) async fn install_tokens(&self, tokens: Tokens) -> AppResult<()> {
        if let Some(refresh) = &tokens.refresh_token {
            self.vault.save(&self.client_id()?, refresh)?;
        }
        self.needs_reconnect.store(false, Ordering::SeqCst);
        *self.access.lock().await = Some(AccessToken {
            value: tokens.access_token,
            expires_at: Instant::now() + Duration::from_secs(tokens.expires_in.saturating_sub(60)),
        });
        Ok(())
    }

    pub(crate) fn set_display_name(&self, name: Option<String>) {
        *self.display_name.lock().unwrap() = name;
    }

    pub(crate) fn display_name(&self) -> Option<String> {
        self.display_name.lock().unwrap().clone()
    }

    /// A valid access token, refreshing it if needed. Holding the async lock across
    /// the refresh means concurrent callers share one refresh, which matters because
    /// Spotify may rotate the refresh token and invalidate the old one.
    pub(crate) async fn access_token(&self, force_refresh: bool, stale: Option<&str>) -> AppResult<String> {
        let mut access = self.access.lock().await;
        if let Some(token) = access.as_ref() {
            let replaced_since_failure = stale.is_some_and(|s| s != token.value);
            if replaced_since_failure || (!force_refresh && Instant::now() < token.expires_at) {
                return Ok(token.value.clone());
            }
        }
        let client_id = self.client_id()?;
        let refresh = self.vault.load(&client_id)?.ok_or_else(|| {
            AppError::new("spotify_not_connected", "Connect your Spotify account to use this.")
        })?;
        match oauth::refresh(&self.http, &self.endpoints, &client_id, &refresh).await {
            Ok(tokens) => {
                if let Some(rotated) = &tokens.refresh_token {
                    self.vault.save(&client_id, rotated)?;
                }
                let value = tokens.access_token;
                *access = Some(AccessToken {
                    value: value.clone(),
                    expires_at: Instant::now() + Duration::from_secs(tokens.expires_in.saturating_sub(60)),
                });
                Ok(value)
            }
            Err(e) if e.code == "spotify_auth_revoked" => {
                // The login is dead. Keeping it would only repeat this failure.
                *access = None;
                self.vault.clear(&client_id)?;
                self.set_display_name(None);
                self.needs_reconnect.store(true, Ordering::SeqCst);
                Err(e)
            }
            Err(e) => Err(e),
        }
    }

    pub async fn disconnect(&self) -> AppResult<()> {
        *self.access.lock().await = None;
        self.set_display_name(None);
        self.needs_reconnect.store(false, Ordering::SeqCst);
        let client_id = self.client_id.lock().unwrap().clone();
        match client_id {
            Some(id) => self.vault.clear(&id),
            None => Ok(()),
        }
    }

    pub fn cancel_connect(&self) {
        if let Some(flag) = self.connect_cancel.lock().unwrap().as_ref() {
            flag.store(true, Ordering::SeqCst);
        }
    }
}

#[cfg(test)]
pub(crate) mod test_support {
    use super::*;
    use std::io::{Read, Write};
    use std::net::TcpListener;

    /// Holds the token for the test Client ID in a shared slot the test can inspect.
    /// Any other Client ID has no token, as in the real per-ID store.
    #[derive(Default)]
    pub struct MemoryVault(pub Arc<Mutex<Option<String>>>);

    pub fn test_client() -> String {
        "a".repeat(32)
    }

    impl TokenVault for MemoryVault {
        fn load(&self, client_id: &str) -> AppResult<Option<String>> {
            Ok(if client_id == test_client() { self.0.lock().unwrap().clone() } else { None })
        }
        fn save(&self, client_id: &str, token: &str) -> AppResult<()> {
            assert_eq!(client_id, test_client(), "token saved under the wrong Client ID");
            *self.0.lock().unwrap() = Some(token.to_string());
            Ok(())
        }
        fn clear(&self, client_id: &str) -> AppResult<()> {
            if client_id == test_client() {
                *self.0.lock().unwrap() = None;
            }
            Ok(())
        }
    }

    pub struct Canned {
        pub status: u16,
        pub headers: Vec<(&'static str, &'static str)>,
        pub body: String,
    }

    pub fn canned(status: u16, body: &str) -> Canned {
        Canned { status, headers: vec![], body: body.to_string() }
    }

    /// A local stand-in for Spotify's servers that replays scripted responses and
    /// records each request, used to test our handling of each failure. It says
    /// nothing about Spotify's real behaviour.
    pub fn mock_server(responses: Vec<Canned>) -> (String, Arc<Mutex<Vec<String>>>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let log = Arc::new(Mutex::new(Vec::new()));
        let seen = log.clone();
        std::thread::spawn(move || {
            for response in responses {
                let (mut stream, _) = listener.accept().unwrap();
                let mut buffer = vec![0u8; 16 * 1024];
                let mut request = Vec::new();
                loop {
                    let n = stream.read(&mut buffer).unwrap();
                    request.extend_from_slice(&buffer[..n]);
                    let text = String::from_utf8_lossy(&request);
                    if let Some(end) = text.find("\r\n\r\n") {
                        let length = text
                            .lines()
                            .find_map(|l| l.to_ascii_lowercase().strip_prefix("content-length: ").map(|v| v.trim().parse::<usize>().unwrap()))
                            .unwrap_or(0);
                        if request.len() >= end + 4 + length || n == 0 {
                            break;
                        }
                    }
                    if n == 0 {
                        break;
                    }
                }
                seen.lock().unwrap().push(String::from_utf8_lossy(&request).into_owned());
                let mut head = format!(
                    "HTTP/1.1 {} X\r\nContent-Length: {}\r\nConnection: close\r\n",
                    response.status,
                    response.body.len()
                );
                for (k, v) in &response.headers {
                    head.push_str(&format!("{k}: {v}\r\n"));
                }
                head.push_str("\r\n");
                let _ = stream.write_all(head.as_bytes());
                let _ = stream.write_all(response.body.as_bytes());
            }
        });
        (base, log)
    }

    pub fn service(base: &str, refresh: Option<&str>) -> (SpotifyService, Arc<Mutex<Option<String>>>) {
        let vault = MemoryVault::default();
        *vault.0.lock().unwrap() = refresh.map(str::to_string);
        let shared = vault.0.clone();
        let endpoints = Endpoints { accounts: base.to_string(), api: base.to_string() };
        (SpotifyService::new(Some(test_client()), endpoints, Box::new(vault)), shared)
    }

    pub fn block_on<F: std::future::Future>(future: F) -> F::Output {
        tauri::async_runtime::block_on(future)
    }
}

#[cfg(test)]
mod tests {
    use super::test_support::*;
    use super::*;

    #[test]
    fn client_id_shape() {
        assert!(valid_client_id(&"a1".repeat(16)));
        assert!(!valid_client_id("short"));
        assert!(!valid_client_id(&"z".repeat(32)));
    }

    #[test]
    fn status_reflects_the_vault() {
        let (service, vault) = service("http://127.0.0.1:1", Some("r"));
        assert!(service.status().connected);
        *vault.lock().unwrap() = None;
        assert!(!service.status().connected);
    }

    #[test]
    fn expired_token_refreshes_and_stores_rotation() {
        let (base, log) = mock_server(vec![canned(
            200,
            r#"{"access_token":"new","expires_in":3600,"refresh_token":"rotated","token_type":"Bearer"}"#,
        )]);
        let (service, vault) = service(&base, Some("old"));
        assert_eq!(block_on(service.access_token(false, None)).unwrap(), "new");
        assert_eq!(vault.lock().unwrap().as_deref(), Some("rotated"));
        let request = log.lock().unwrap()[0].clone();
        assert!(request.contains("grant_type=refresh_token"));
        assert!(request.contains("refresh_token=old"));
        assert!(!request.contains("client_secret"));
    }

    #[test]
    fn revoked_refresh_token_clears_login() {
        let (base, _) = mock_server(vec![canned(400, r#"{"error":"invalid_grant","error_description":"Refresh token revoked"}"#)]);
        let (service, vault) = service(&base, Some("old"));
        let err = block_on(service.access_token(false, None)).unwrap_err();
        assert_eq!(err.code, "spotify_auth_revoked");
        assert_eq!(*vault.lock().unwrap(), None);
        assert!(service.status().needs_reconnect);
    }

    #[test]
    fn network_failure_keeps_the_login() {
        // Being offline must not sign the user out.
        let (service, vault) = service("http://127.0.0.1:1", Some("old"));
        let err = block_on(service.access_token(false, None)).unwrap_err();
        assert_eq!(err.code, "network");
        assert_eq!(vault.lock().unwrap().as_deref(), Some("old"));
    }

    #[test]
    fn no_login_is_reported() {
        let (service, _) = service("http://127.0.0.1:1", None);
        assert_eq!(block_on(service.access_token(false, None)).unwrap_err().code, "spotify_not_connected");
    }

    #[test]
    fn tokens_are_kept_per_client_id() {
        assert_ne!(credential_target(&"a".repeat(32)), credential_target(&"b".repeat(32)));
        assert!(credential_target("x").starts_with("SIDEPLAY/spotify/refresh-token/"));
    }

    #[test]
    fn changing_the_client_id_never_touches_the_existing_login() {
        // With another Client ID, nothing is sent to Spotify and nothing is cleared.
        let (service, vault) = service("http://127.0.0.1:1", Some("real-login"));
        service.set_client_id(Some("b".repeat(32)));
        assert!(!service.status().connected);
        assert_eq!(block_on(service.access_token(false, None)).unwrap_err().code, "spotify_not_connected");
        block_on(service.disconnect()).unwrap();
        assert_eq!(vault.lock().unwrap().as_deref(), Some("real-login"));
        service.set_client_id(Some(test_client()));
        assert!(service.status().connected);
    }

    #[test]
    fn without_a_client_id_nothing_is_connected() {
        let (service, _) = service("http://127.0.0.1:1", Some("r"));
        service.set_client_id(None);
        assert!(!service.status().connected);
    }

    #[test]
    fn disconnect_clears_everything() {
        let (service, vault) = service("http://127.0.0.1:1", Some("r"));
        service.set_display_name(Some("Name".into()));
        block_on(service.disconnect()).unwrap();
        assert_eq!(*vault.lock().unwrap(), None);
        assert_eq!(service.status().display_name, None);
    }
}
