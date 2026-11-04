//! AFTERGLOW: a fullscreen, app-owned overlay on one monitor. It's an ordinary
//! borderless, transparent, always-on-top window that is created on entry and
//! closed on exit, so nothing about the desktop is changed and leaving it always
//! restores things exactly as they were.

use crate::audio::AudioEngine;
use crate::error::{AppError, AppResult};
use crate::surfaces::BROWSER_ARGS;
use std::time::Duration;
use tauri::utils::config::{BackgroundThrottlingPolicy, Color};
use tauri::{AppHandle, Emitter, Manager, PhysicalPosition, PhysicalSize, WebviewUrl, WebviewWindowBuilder};

pub const LABEL: &str = "afterglow";

fn publish(app: &AppHandle, open: bool) {
    let _ = app.emit_to("main", "afterglow://state", serde_json::json!({ "open": open }));
}

pub fn is_open(app: &AppHandle) -> bool {
    app.get_window(LABEL).is_some()
}

/// Opens the overlay on the monitor holding SIDEPLAY, covering the taskbar too.
pub fn open(app: &AppHandle) -> AppResult<()> {
    if let Some(window) = app.get_window(LABEL) {
        window.set_focus()?;
        return Ok(());
    }
    let main = app.get_window("main").ok_or_else(|| AppError::new("native", "The main window is unavailable."))?;
    let monitor = main
        .current_monitor()?
        .or(main.primary_monitor()?)
        .ok_or_else(|| AppError::new("native", "No monitor is available."))?;
    let window = WebviewWindowBuilder::new(app, LABEL, WebviewUrl::App("index.html".into()))
        .title("SIDEPLAY AFTERGLOW")
        .decorations(false)
        .transparent(true)
        .shadow(false)
        .resizable(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .focused(true)
        // Shown by `ready` once the page has painted its first transparent frame.
        .visible(false)
        .use_https_scheme(true)
        .additional_browser_args(BROWSER_ARGS)
        .background_throttling(BackgroundThrottlingPolicy::Disabled)
        .background_color(Color(0, 0, 0, 0))
        .build()?;
    let position: PhysicalPosition<i32> = *monitor.position();
    let size: PhysicalSize<u32> = *monitor.size();
    window.set_position(position)?;
    window.set_size(size)?;
    publish(app, true);

    // If the page fails to load, the overlay mustn't stay invisible but open.
    let fallback = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_secs(3)).await;
        if let Some(window) = fallback.get_webview_window(LABEL) {
            if !window.is_visible().unwrap_or(true) {
                log::warn!("afterglow didn't report ready; closing it");
                let _ = close(&fallback);
            }
        }
    });
    Ok(())
}

pub fn ready(app: &AppHandle) -> AppResult<()> {
    if let Some(window) = app.get_webview_window(LABEL) {
        window.show()?;
        window.set_focus()?;
    }
    Ok(())
}

/// Closes the overlay and stops audio capture with it.
pub fn close(app: &AppHandle) -> AppResult<()> {
    app.state::<AudioEngine>().stop();
    if let Some(window) = app.get_webview_window(LABEL) {
        window.close()?;
    }
    publish(app, false);
    Ok(())
}

/// Asks the overlay to play its exit transition, then closes it regardless, so
/// the shortcut always gets the user out even if the page has stopped responding.
pub fn request_exit(app: &AppHandle) {
    let _ = app.emit_to(LABEL, "afterglow://exit", ());
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_millis(900)).await;
        if is_open(&app) {
            let _ = close(&app);
        }
    });
}

/// Called when the window is destroyed some other way, such as Alt+F4.
pub fn on_destroyed(app: &AppHandle) {
    app.state::<AudioEngine>().stop();
    publish(app, false);
}
