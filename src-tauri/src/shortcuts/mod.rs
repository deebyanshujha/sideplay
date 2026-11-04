use crate::error::{AppError, AppResult};
use crate::persistence::SettingsStore;
use serde::Serialize;
use std::sync::Mutex;
use tauri::{AppHandle, Manager};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutState};

#[derive(Debug, Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ShortcutStatus {
    pub accelerator: String,
    pub registered: bool,
    pub error: Option<String>,
}

#[derive(Default)]
pub struct ShortcutManager {
    status: Mutex<ShortcutStatus>,
}

fn parse(accelerator: &str) -> AppResult<Shortcut> {
    accelerator
        .parse::<Shortcut>()
        .map_err(|_| AppError::new("shortcut_invalid", format!("\"{accelerator}\" is not a valid shortcut.")))
}

fn register(app: &AppHandle, shortcut: Shortcut) -> Result<(), String> {
    app.global_shortcut()
        .on_shortcut(shortcut, |app, _, event| {
            if event.state == ShortcutState::Pressed {
                crate::toggle(app);
            }
        })
        .map_err(|e| e.to_string())
}

impl ShortcutManager {
    pub fn status(&self) -> ShortcutStatus {
        self.status.lock().unwrap().clone()
    }

    /// A failure here doesn't stop the launch. Another app may own the key, so the
    /// failure is recorded and shown in settings, and the tray still works.
    pub fn register_saved(&self, app: &AppHandle) {
        let accelerator = app.state::<SettingsStore>().get().shortcut;
        let result = parse(&accelerator)
            .map_err(|e| e.message)
            .and_then(|shortcut| register(app, shortcut));
        if let Err(e) = &result {
            log::warn!("could not register {accelerator}: {e}");
        }
        *self.status.lock().unwrap() = ShortcutStatus {
            accelerator,
            registered: result.is_ok(),
            error: result.err(),
        };
    }

    /// Swaps the shortcut, putting the old one back if the new one can't be taken,
    /// so a failed change never leaves the user without a working shortcut.
    pub fn change(&self, app: &AppHandle, accelerator: &str) -> AppResult<ShortcutStatus> {
        let next = parse(accelerator)?;
        let previous = app.state::<SettingsStore>().get().shortcut;
        let previous_parsed = parse(&previous).ok();
        if let Some(old) = previous_parsed {
            let _ = app.global_shortcut().unregister(old);
        }
        if let Err(e) = register(app, next) {
            let restored = previous_parsed.map(|old| register(app, old).is_ok()).unwrap_or(false);
            *self.status.lock().unwrap() = ShortcutStatus {
                accelerator: previous.clone(),
                registered: restored,
                error: (!restored).then(|| "The previous shortcut could not be restored.".to_string()),
            };
            return Err(AppError::new(
                "shortcut_taken",
                format!("\"{accelerator}\" could not be registered, so {previous} stays active. Another app may be using it. ({e})"),
            ));
        }
        app.state::<SettingsStore>().update(|s| s.shortcut = accelerator.to_string());
        let status = ShortcutStatus {
            accelerator: accelerator.to_string(),
            registered: true,
            error: None,
        };
        *self.status.lock().unwrap() = status.clone();
        Ok(status)
    }
}
