mod afterglow;
mod audio;
mod commands;
mod error;
mod logging;
mod persistence;
mod services;
mod shortcuts;
mod surfaces;
mod window_manager;

use audio::AudioEngine;
use persistence::{SettingsStore, StartupMode};
use services::youtube_api::YoutubeApi;
use services::spotify::{Endpoints, SpotifyService, WindowsVault};
use shortcuts::ShortcutManager;
use std::time::Duration;
use surfaces::SurfaceManager;
use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager, WindowEvent};
use window_manager::WindowManager;

/// The shortcut and the tray icon. Inside AFTERGLOW they first get the user out of it,
/// so the overlay can never trap anyone.
pub(crate) fn toggle(app: &AppHandle) {
    if afterglow::is_open(app) {
        afterglow::request_exit(app);
        let _ = app.state::<WindowManager>().show(app);
        return;
    }
    if let Err(e) = app.state::<WindowManager>().toggle_visibility(app) {
        log::error!("toggle failed: {}", e.message);
    }
}

/// The tray is the way back when the shortcut is unavailable, since closing the
/// window only hides it.
fn build_tray(app: &AppHandle) -> tauri::Result<()> {
    let show_hide = MenuItem::with_id(app, "toggle", "Show / hide", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "Quit SIDEPLAY", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&show_hide, &quit])?;
    let mut tray = TrayIconBuilder::with_id("main")
        .tooltip("SIDEPLAY")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id().as_ref() {
            "toggle" => toggle(app),
            "quit" => {
                app.state::<SettingsStore>().flush();
                app.exit(0);
            }
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = event {
                toggle(tray.app_handle());
            }
        });
    if let Some(icon) = app.default_window_icon() {
        tray = tray.icon(icon.clone());
    }
    tray.build(app)?;
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let handler: Box<dyn Fn(tauri::ipc::Invoke) -> bool + Send + Sync> = Box::new(tauri::generate_handler![
        commands::get_bootstrap,
        commands::app_ready,
        commands::app_quit,
        commands::prefs_update,
        commands::shortcut_set,
        commands::open_external,
        commands::window_set_layout,
        commands::window_set_always_on_top,
        commands::window_hide,
        commands::window_dock,
        commands::window_undock,
        commands::window_dock_expand,
        commands::window_dock_collapse,
        commands::window_dock_set_pinned,
        commands::window_monitors,
        commands::surface_show,
        commands::surface_hide,
        commands::surface_close,
        commands::media_command,
        commands::media_parse_url,
        commands::media_metadata,
        commands::clear_web_data,
        commands::spotify_status,
        commands::spotify_set_client_id,
        commands::spotify_connect,
        commands::spotify_cancel_connect,
        commands::spotify_disconnect,
        commands::spotify_playback,
        commands::spotify_control,
        commands::spotify_devices,
        commands::spotify_transfer,
        commands::spotify_play,
        commands::spotify_search,
        commands::spotify_album_tracks,
        commands::spotify_liked_tracks,
        commands::spotify_tracks_liked,
        commands::spotify_set_track_liked,
        commands::spotify_saved_albums,
        commands::spotify_open_app,
        commands::spotify_device_start,
        commands::spotify_device_command,
        commands::lyrics_find,
        commands::spotify_device_stop,
        commands::window_minimize,
        commands::window_set_fullscreen,
        commands::afterglow_open,
        commands::afterglow_ready,
        commands::afterglow_close,
        commands::audio_start,
        commands::audio_stop,
        commands::audio_status,
        commands::youtube_set_api_key,
        commands::youtube_search,
        commands::youtube_popular,
        commands::youtube_search_external,
    ]);

    tauri::Builder::default()
        // Must be registered first, so a second launch can't start any other setup.
        .plugin(tauri_plugin_single_instance::init(|app, _, _| {
            if let Err(e) = app.state::<WindowManager>().show(app) {
                log::error!("could not reveal window: {}", e.message);
            }
        }))
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .plugin(tauri_plugin_opener::init())
        .register_uri_scheme_protocol("media", |ctx, request| {
            let app = ctx.app_handle().clone();
            surfaces::protocol::handle(ctx, request, app)
        })
        // Second line of defence behind the capability ACL: only the app's own two
        // bundled webviews can invoke anything, and capabilities limit each further.
        .invoke_handler(move |invoke| {
            if !["main", afterglow::LABEL].contains(&invoke.message.webview().label()) {
                invoke.resolver.reject("Not permitted.");
                return true;
            }
            handler(invoke)
        })
        .on_window_event(|window, event| {
            let app = window.app_handle();
            if window.label() == afterglow::LABEL {
                if let WindowEvent::Destroyed = event {
                    afterglow::on_destroyed(app);
                }
                return;
            }
            if window.label() != "main" {
                return;
            }
            match event {
                WindowEvent::CloseRequested { api, .. } => {
                    api.prevent_close();
                    if let Err(e) = app.state::<WindowManager>().hide(app) {
                        log::error!("hide failed: {}", e.message);
                    }
                }
                WindowEvent::Moved(_) => app.state::<WindowManager>().on_moved(app),
                WindowEvent::Resized(_) => app.state::<WindowManager>().on_resized(app),
                _ => {}
            }
        })
        .setup(|app| {
            let handle = app.handle().clone();
            logging::init(&app.path().app_log_dir()?);
            let store = SettingsStore::load(app.path().app_config_dir()?.join("settings.json"));
            let settings = store.get();
            app.manage(store);
            app.manage(WindowManager::default());
            app.manage(ShortcutManager::default());
            app.manage(SurfaceManager::default());
            app.manage(AudioEngine::default());
            app.manage(YoutubeApi::new("https://www.googleapis.com/youtube/v3"));
            app.manage(services::lyrics::LyricsService::new(services::lyrics::Endpoints::default()));
            if let Some(id) = &settings.spotify_client_id {
                WindowsVault::migrate_legacy(id);
            }
            app.manage(SpotifyService::new(settings.spotify_client_id, Endpoints::default(), Box::new(WindowsVault)));

            build_tray(&handle)?;
            handle.state::<ShortcutManager>().register_saved(&handle);
            handle.state::<WindowManager>().restore(&handle)?;
            if let Err(e) = window_manager::apply_appearance(&handle, settings.prefs.appearance) {
                log::warn!("couldn't apply the window appearance: {e:?}");
            }

            // If the frontend fails to start, the app must still be reachable.
            let fallback = handle.clone();
            tauri::async_runtime::spawn(async move {
                tokio::time::sleep(Duration::from_secs(5)).await;
                let hidden_start = fallback.state::<SettingsStore>().get().prefs.startup_mode == StartupMode::Hidden;
                let visible = fallback
                    .get_window("main")
                    .and_then(|w| w.is_visible().ok())
                    .unwrap_or(true);
                if !hidden_start && !visible && !fallback.state::<WindowManager>().state(&fallback).visible {
                    log::warn!("frontend did not report ready; showing the window anyway");
                    let _ = fallback.state::<WindowManager>().show(&fallback);
                }
            });
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running SIDEPLAY");
}
