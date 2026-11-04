//! The window engine. Layout (floating, mini, docked) and visibility are separate
//! pieces of state, so a hidden mini player comes back as a mini player.

pub mod geometry;

use crate::error::{AppError, AppResult};
use crate::persistence::{Appearance, DockConfig, Layout, SettingsStore, StartupMode};
use crate::surfaces;
use geometry::{dock_panel_limit, dock_rect, ensure_visible, fills, fit_inside, monitor_for_point, nearest_edge, offset_along_edge, Edge, Rect};
use serde::{Deserialize, Serialize};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, LogicalSize, Manager, PhysicalPosition, PhysicalSize, Size, Window};

const FLOATING_MIN: (f64, f64) = (340.0, 420.0);
const FLOATING_DEFAULT: (f64, f64) = (420.0, 660.0);
const DOCK_MIN: (f64, f64) = (340.0, 420.0);
// Room for the artwork, a live equalizer and the drag grip.
const HANDLE_LONG: f64 = 132.0;
const HANDLE_SHORT: f64 = 22.0;
/// Moves within this window of a programmatic change are our own, not the user's.
const SETTLE: Duration = Duration::from_millis(400);

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub enum MiniVariant {
    /// Artwork and controls. Used when no player surface has to stay on screen.
    #[default]
    Strip,
    /// Room for Spotify's compact embed.
    Embed,
    /// A YouTube player must keep a viewport of at least 200x200.
    Video,
}

impl MiniVariant {
    fn size(self) -> (f64, f64) {
        match self {
            MiniVariant::Strip => (372.0, 92.0),
            MiniVariant::Embed => (392.0, 128.0),
            // A 436x245 (16:9) video across the width, and a 39 px strip for the title.
            MiniVariant::Video => (448.0, 290.0),
        }
    }
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct WindowState {
    pub layout: Layout,
    pub visible: bool,
    pub always_on_top: bool,
    pub mini_variant: MiniVariant,
    pub dock_edge: Edge,
    pub dock_expanded: bool,
    pub dock_pinned: bool,
    pub fullscreen: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MonitorInfo {
    pub name: String,
    pub width: i32,
    pub height: i32,
    pub scale: f64,
    pub current: bool,
}

struct Monitors {
    names: Vec<Option<String>>,
    work: Vec<Rect>,
    scale: Vec<f64>,
    primary: usize,
}

struct Inner {
    layout: Layout,
    visible: bool,
    mini_variant: MiniVariant,
    dock_expanded: bool,
    fullscreen: bool,
    ignore_moves_until: Instant,
}

pub struct WindowManager {
    inner: Mutex<Inner>,
    dock_watch: AtomicU64,
    snap_generation: AtomicU64,
}

impl Default for WindowManager {
    fn default() -> Self {
        Self {
            inner: Mutex::new(Inner {
                layout: Layout::Floating,
                visible: false,
                mini_variant: MiniVariant::Strip,
                dock_expanded: false,
                fullscreen: false,
                ignore_moves_until: Instant::now(),
            }),
            dock_watch: AtomicU64::new(0),
            snap_generation: AtomicU64::new(0),
        }
    }
}

/// Must be `get_window`: `get_webview_window` returns nothing once a window has a
/// second webview, which is the case whenever a player is open.
fn main_window(app: &AppHandle) -> AppResult<Window> {
    app.get_window("main")
        .ok_or_else(|| AppError::new("native", "The main window is unavailable."))
}

fn monitors(window: &Window) -> AppResult<Monitors> {
    let all = window.available_monitors()?;
    let primary_name = window.primary_monitor()?.and_then(|m| m.name().cloned());
    let mut out = Monitors {
        names: Vec::new(),
        work: Vec::new(),
        scale: Vec::new(),
        primary: 0,
    };
    for (i, monitor) in all.iter().enumerate() {
        let area = monitor.work_area();
        out.work.push(Rect {
            x: area.position.x,
            y: area.position.y,
            w: area.size.width as i32,
            h: area.size.height as i32,
        });
        out.names.push(monitor.name().cloned());
        out.scale.push(monitor.scale_factor());
        if monitor.name().cloned() == primary_name {
            out.primary = i;
        }
    }
    Ok(out)
}

fn outer_rect(window: &Window) -> AppResult<Rect> {
    let position = window.outer_position()?;
    let size = window.outer_size()?;
    Ok(Rect {
        x: position.x,
        y: position.y,
        w: size.width as i32,
        h: size.height as i32,
    })
}

fn apply_rect(window: &Window, rect: Rect) -> AppResult<()> {
    let set = |w: i32, h: i32| window.set_size(Size::Physical(PhysicalSize::new(w.max(1) as u32, h.max(1) as u32)));
    set(rect.w, rect.h)?;
    // set_size adds a frame allowance to undecorated windows, which have no frame.
    // Measuring and correcting keeps saved sizes from growing at each restart.
    let actual = window.outer_size()?;
    let (extra_w, extra_h) = (actual.width as i32 - rect.w, actual.height as i32 - rect.h);
    if extra_w != 0 || extra_h != 0 {
        set(rect.w - extra_w, rect.h - extra_h)?;
    }
    window.set_position(PhysicalPosition::new(rect.x, rect.y))?;
    Ok(())
}

impl WindowManager {
    pub fn state(&self, app: &AppHandle) -> WindowState {
        let inner = self.inner.lock().unwrap();
        let settings = app.state::<SettingsStore>().get();
        WindowState {
            layout: inner.layout,
            visible: inner.visible,
            always_on_top: settings.window.always_on_top,
            mini_variant: inner.mini_variant,
            dock_edge: settings.window.dock.edge,
            dock_expanded: inner.dock_expanded,
            dock_pinned: settings.window.dock.pinned,
            fullscreen: inner.fullscreen,
        }
    }

    fn publish(&self, app: &AppHandle) {
        if let Err(e) = app.emit_to("main", "window://state", self.state(app)) {
            log::warn!("could not publish window state: {e}");
        }
    }

    fn mark_programmatic(&self) {
        self.inner.lock().unwrap().ignore_moves_until = Instant::now() + SETTLE;
    }

    /// Puts the window into the startup layout. It stays invisible until the
    /// frontend reports it has rendered, which avoids a blank flash.
    pub fn restore(&self, app: &AppHandle) -> AppResult<()> {
        let window = main_window(app)?;
        rounded_corners(&window);
        let settings = app.state::<SettingsStore>().get();
        let layout = match settings.prefs.startup_mode {
            StartupMode::Last | StartupMode::Hidden => settings.window.layout,
            StartupMode::Floating => Layout::Floating,
            StartupMode::Mini => Layout::Mini,
            StartupMode::Docked => Layout::Docked,
        };
        self.enter_layout(app, layout, None)
    }

    pub fn app_ready(&self, app: &AppHandle) -> AppResult<()> {
        if app.state::<SettingsStore>().get().prefs.startup_mode == StartupMode::Hidden {
            self.publish(app);
            return Ok(());
        }
        self.show(app)
    }

    pub fn show(&self, app: &AppHandle) -> AppResult<()> {
        let window = main_window(app)?;
        self.inner.lock().unwrap().visible = true;
        window.show()?;
        window.set_focus()?;
        surfaces::on_window_shown(app);
        self.publish(app);
        Ok(())
    }

    /// Hides without activating anything: focus falls back to whichever app had it.
    /// Audio is deliberately left alone here; only the video preference pauses.
    pub fn hide(&self, app: &AppHandle) -> AppResult<()> {
        let window = main_window(app)?;
        self.inner.lock().unwrap().visible = false;
        window.hide()?;
        surfaces::on_window_hidden(app);
        self.publish(app);
        Ok(())
    }

    pub fn toggle_visibility(&self, app: &AppHandle) -> AppResult<()> {
        // Trust the OS over our flag, in case something else changed the window.
        if main_window(app)?.is_visible()? {
            self.hide(app)
        } else {
            self.show(app)
        }
    }

    pub fn set_layout(&self, app: &AppHandle, layout: Layout, variant: Option<MiniVariant>) -> AppResult<()> {
        self.enter_layout(app, layout, variant)?;
        app.state::<SettingsStore>().update(|s| s.window.layout = layout);
        self.publish(app);
        Ok(())
    }

    fn enter_layout(&self, app: &AppHandle, layout: Layout, variant: Option<MiniVariant>) -> AppResult<()> {
        let window = main_window(app)?;
        {
            let mut inner = self.inner.lock().unwrap();
            inner.layout = layout;
            if let Some(variant) = variant {
                inner.mini_variant = variant;
            }
            if layout == Layout::Docked {
                inner.dock_expanded = app.state::<SettingsStore>().get().window.dock.pinned;
            } else {
                inner.dock_expanded = false;
            }
        }
        self.mark_programmatic();
        self.stop_dock_watch();
        match layout {
            Layout::Floating => self.apply_floating(app, &window),
            // The mini player and the dock are fixed shapes that never fill the screen.
            Layout::Mini => {
                window.set_maximizable(false)?;
                self.apply_mini(app, &window)
            }
            Layout::Docked => {
                window.set_maximizable(false)?;
                self.apply_dock(app, &window)
            }
        }
    }

    fn apply_floating(&self, app: &AppHandle, window: &Window) -> AppResult<()> {
        let settings = app.state::<SettingsStore>().get();
        window.set_skip_taskbar(false)?;
        window.set_resizable(true)?;
        window.set_min_size(Some(Size::Logical(LogicalSize::new(FLOATING_MIN.0, FLOATING_MIN.1))))?;
        window.set_always_on_top(settings.window.always_on_top)?;
        let allow_fill = settings.prefs.allow_fill_screen;
        // Without the maximize box, Windows won't maximize it by dragging to the top
        // of the screen, Win+Up or a double-click.
        window.set_maximizable(allow_fill)?;
        let screens = monitors(window)?;
        let saved = settings.window.floating.map(|rect| ensure_visible(rect, &screens.work, screens.primary));
        // Earlier versions could save a whole-screen size; that's repaired here.
        let target = match saved {
            Some(rect) if allow_fill || !fills_its_monitor(rect, &screens) => rect,
            Some(_) => {
                let repaired = default_floating(&screens);
                app.state::<SettingsStore>().update(|s| s.window.floating = Some(repaired));
                repaired
            }
            None => default_floating(&screens),
        };
        apply_rect(window, target)
    }

    /// Windows maximized or snapped the floating window over the whole screen. Unless
    /// that's allowed, put it back as it was. Returns true when it covers the screen,
    /// so that size is never saved as the window's normal one.
    fn check_fill(&self, app: &AppHandle, window: &Window, rect: Rect) -> bool {
        let Ok(screens) = monitors(window) else { return false };
        let maximized = window.is_maximized().unwrap_or(false);
        if !maximized && !fills_its_monitor(rect, &screens) {
            return false;
        }
        if !app.state::<SettingsStore>().get().prefs.allow_fill_screen {
            self.mark_programmatic();
            if maximized {
                let _ = window.unmaximize();
            }
            let settings = app.state::<SettingsStore>().get();
            let previous = settings.window.floating.filter(|r| !fills_its_monitor(*r, &screens)).unwrap_or_else(|| default_floating(&screens));
            let _ = apply_rect(window, previous);
        }
        true
    }

    /// Applies the "let it fill the screen" preference to the window right away.
    pub fn set_allow_fill(&self, app: &AppHandle, allow: bool) -> AppResult<()> {
        let window = main_window(app)?;
        if self.inner.lock().unwrap().layout == Layout::Floating {
            window.set_maximizable(allow)?;
            if !allow {
                if let Ok(rect) = outer_rect(&window) {
                    self.check_fill(app, &window, rect);
                }
            }
        }
        Ok(())
    }

    fn apply_mini(&self, app: &AppHandle, window: &Window) -> AppResult<()> {
        let settings = app.state::<SettingsStore>().get();
        let variant = self.inner.lock().unwrap().mini_variant;
        let screens = monitors(window)?;
        // Mini should not cost a taskbar slot, and must stay findable over other windows.
        window.set_skip_taskbar(true)?;
        window.set_always_on_top(true)?;
        window.set_min_size(None::<Size>)?;
        window.set_resizable(false)?;
        let origin = settings.window.mini_position.unwrap_or_else(|| {
            let work = screens.work.get(screens.primary).copied().unwrap_or(Rect { x: 0, y: 0, w: 1280, h: 720 });
            (work.right() - 500, work.bottom() - 260)
        });
        let index = monitor_for_point(origin, &screens.work).unwrap_or(screens.primary);
        let scale = screens.scale.get(index).copied().unwrap_or(1.0);
        let (w, h) = variant.size();
        let rect = Rect {
            x: origin.0,
            y: origin.1,
            w: (w * scale).round() as i32,
            h: (h * scale).round() as i32,
        };
        // Mini sizes differ by variant, so a position saved for one may not fit another.
        let work = screens.work.get(index).copied().unwrap_or(rect);
        apply_rect(window, fit_inside(rect, work))
    }

    fn apply_dock(&self, app: &AppHandle, window: &Window) -> AppResult<()> {
        let settings = app.state::<SettingsStore>().get();
        let dock = &settings.window.dock;
        let screens = monitors(window)?;
        // A named monitor may have been unplugged since the last run.
        let index = dock
            .monitor
            .as_ref()
            .and_then(|name| screens.names.iter().position(|n| n.as_ref() == Some(name)))
            .unwrap_or(screens.primary);
        let work = *screens.work.get(index).ok_or_else(|| AppError::new("native", "No monitor is available."))?;
        let scale = screens.scale.get(index).copied().unwrap_or(1.0);
        let expanded = self.inner.lock().unwrap().dock_expanded;

        window.set_skip_taskbar(true)?;
        window.set_always_on_top(true)?;
        window.set_min_size(None::<Size>)?;
        let size = if expanded {
            window.set_resizable(true)?;
            window.set_min_size(Some(Size::Logical(LogicalSize::new(DOCK_MIN.0, DOCK_MIN.1))))?;
            let saved = ((f64::from(dock.expanded_width) * scale).round() as i32, (f64::from(dock.expanded_height) * scale).round() as i32);
            if settings.prefs.allow_fill_screen || dock_panel_limit(saved, work) == saved {
                saved
            } else {
                // Saved over the screen (possible before the limit existed): back to the usual panel.
                let usual = DockConfig::default();
                app.state::<SettingsStore>().update(|s| {
                    s.window.dock.expanded_width = usual.expanded_width;
                    s.window.dock.expanded_height = usual.expanded_height;
                });
                dock_panel_limit(
                    ((f64::from(usual.expanded_width) * scale).round() as i32, (f64::from(usual.expanded_height) * scale).round() as i32),
                    work,
                )
            }
        } else {
            window.set_resizable(false)?;
            let long = (HANDLE_LONG * scale).round() as i32;
            let short = (HANDLE_SHORT * scale).round() as i32;
            if dock.edge.is_vertical() {
                (short, long)
            } else {
                (long, short)
            }
        };
        apply_rect(window, dock_rect(dock.edge, work, size, dock.offset))?;
        if !expanded {
            release_focus(window);
        }
        Ok(())
    }

    /// Docks to `edge` on the monitor the window is mostly on, or to the closest
    /// edge of that monitor if no edge is given.
    pub fn dock(&self, app: &AppHandle, edge: Option<Edge>, monitor: Option<String>) -> AppResult<()> {
        let window = main_window(app)?;
        let screens = monitors(&window)?;
        let center = outer_rect(&window)?.center();
        let index = monitor
            .as_ref()
            .and_then(|name| screens.names.iter().position(|n| n.as_ref() == Some(name)))
            .or_else(|| monitor_for_point(center, &screens.work))
            .ok_or_else(|| AppError::new("native", "No monitor is available."))?;
        let work = screens.work[index];
        let chosen = edge.unwrap_or_else(|| nearest_edge(center, work));
        let name = screens.names[index].clone();
        app.state::<SettingsStore>().update(|s| {
            s.window.dock.edge = chosen;
            s.window.dock.monitor = name;
        });
        self.set_layout(app, Layout::Docked, None)
    }

    pub fn dock_expand(&self, app: &AppHandle) -> AppResult<()> {
        {
            let mut inner = self.inner.lock().unwrap();
            if inner.layout != Layout::Docked || inner.dock_expanded {
                return Ok(());
            }
            inner.dock_expanded = true;
        }
        self.mark_programmatic();
        self.apply_dock(app, &main_window(app)?)?;
        surfaces::on_window_shown(app);
        self.publish(app);
        self.start_dock_watch_if_needed(app);
        Ok(())
    }

    pub fn dock_collapse(&self, app: &AppHandle) -> AppResult<()> {
        {
            let mut inner = self.inner.lock().unwrap();
            if inner.layout != Layout::Docked || !inner.dock_expanded {
                return Ok(());
            }
            inner.dock_expanded = false;
        }
        self.stop_dock_watch();
        self.mark_programmatic();
        self.apply_dock(app, &main_window(app)?)?;
        surfaces::on_window_hidden(app);
        self.publish(app);
        Ok(())
    }

    pub fn dock_set_pinned(&self, app: &AppHandle, pinned: bool) -> AppResult<()> {
        app.state::<SettingsStore>().update(|s| s.window.dock.pinned = pinned);
        if pinned {
            self.stop_dock_watch();
            self.dock_expand(app)?;
        } else {
            self.start_dock_watch_if_needed(app);
        }
        self.publish(app);
        Ok(())
    }

    fn stop_dock_watch(&self) {
        self.dock_watch.fetch_add(1, Ordering::SeqCst);
    }

    /// While an unpinned dock is open, polls the cursor to decide when to collapse.
    /// Native polling is needed because child webviews swallow mouse-leave events.
    /// The task exists only in this state, so normal use pays nothing for it.
    fn start_dock_watch_if_needed(&self, app: &AppHandle) {
        let settings = app.state::<SettingsStore>().get();
        {
            let inner = self.inner.lock().unwrap();
            if inner.layout != Layout::Docked || !inner.dock_expanded || settings.window.dock.pinned {
                return;
            }
        }
        let token = self.dock_watch.fetch_add(1, Ordering::SeqCst) + 1;
        let app = app.clone();
        tauri::async_runtime::spawn(async move {
            let mut outside_since: Option<Instant> = None;
            loop {
                tokio::time::sleep(Duration::from_millis(250)).await;
                let manager = app.state::<WindowManager>();
                if manager.dock_watch.load(Ordering::SeqCst) != token {
                    return;
                }
                let Ok(window) = main_window(&app) else { return };
                let (Ok(rect), Ok(cursor)) = (outer_rect(&window), app.cursor_position()) else {
                    continue;
                };
                let margin = 12;
                let hot = Rect { x: rect.x - margin, y: rect.y - margin, w: rect.w + margin * 2, h: rect.h + margin * 2 };
                // A focused window usually means typing, which shouldn't be interrupted.
                if hot.contains((cursor.x as i32, cursor.y as i32)) || is_foreground(&window) {
                    outside_since = None;
                    continue;
                }
                let since = *outside_since.get_or_insert_with(Instant::now);
                if since.elapsed() >= Duration::from_millis(700) {
                    let _ = manager.dock_collapse(&app);
                    return;
                }
            }
        });
    }

    /// Records user moves. In docked layout, re-snaps once the drag has settled,
    /// which is how dragging the handle moves it to another edge or monitor.
    pub fn on_moved(&self, app: &AppHandle) {
        let (layout, ignore) = {
            let inner = self.inner.lock().unwrap();
            (inner.layout, Instant::now() < inner.ignore_moves_until || !inner.visible || inner.fullscreen)
        };
        if ignore {
            return;
        }
        let Ok(window) = main_window(app) else { return };
        let Ok(rect) = outer_rect(&window) else { return };
        let store = app.state::<SettingsStore>();
        match layout {
            Layout::Floating => {
                if !self.check_fill(app, &window, rect) {
                    store.update(|s| s.window.floating = Some(rect));
                }
            }
            Layout::Mini => store.update(|s| s.window.mini_position = Some((rect.x, rect.y))),
            Layout::Docked => {
                let generation = self.snap_generation.fetch_add(1, Ordering::SeqCst) + 1;
                let app = app.clone();
                tauri::async_runtime::spawn(async move {
                    tokio::time::sleep(Duration::from_millis(250)).await;
                    let manager = app.state::<WindowManager>();
                    if manager.snap_generation.load(Ordering::SeqCst) == generation {
                        let _ = manager.snap_dock(&app);
                    }
                });
            }
        }
    }

    pub fn on_resized(&self, app: &AppHandle) {
        let (layout, expanded, ignore) = {
            let inner = self.inner.lock().unwrap();
            (inner.layout, inner.dock_expanded, Instant::now() < inner.ignore_moves_until || !inner.visible || inner.fullscreen)
        };
        if ignore {
            return;
        }
        let Ok(window) = main_window(app) else { return };
        if window.is_minimized().unwrap_or(false) {
            return;
        }
        let Ok(rect) = outer_rect(&window) else { return };
        let store = app.state::<SettingsStore>();
        match layout {
            Layout::Floating => {
                if !self.check_fill(app, &window, rect) {
                    store.update(|s| s.window.floating = Some(rect));
                }
            }
            Layout::Docked if expanded => {
                let scale = window.scale_factor().unwrap_or(1.0);
                // Only a panel-sized dock is remembered; Windows may stretch it further.
                let mut size = (rect.w, rect.h);
                if !store.get().prefs.allow_fill_screen {
                    if let Ok(screens) = monitors(&window) {
                        let index = monitor_for_point(rect.center(), &screens.work).unwrap_or(screens.primary);
                        if let Some(work) = screens.work.get(index) {
                            size = dock_panel_limit(size, *work);
                        }
                    }
                }
                store.update(|s| {
                    s.window.dock.expanded_width = (f64::from(size.0) / scale).round() as u32;
                    s.window.dock.expanded_height = (f64::from(size.1) / scale).round() as u32;
                });
            }
            _ => {}
        }
    }

    fn snap_dock(&self, app: &AppHandle) -> AppResult<()> {
        let window = main_window(app)?;
        let screens = monitors(&window)?;
        let rect = outer_rect(&window)?;
        let center = rect.center();
        let index = monitor_for_point(center, &screens.work).ok_or_else(|| AppError::new("native", "No monitor is available."))?;
        let work = screens.work[index];
        let edge = nearest_edge(center, work);
        let offset = offset_along_edge(rect, edge, work);
        let name = screens.names[index].clone();
        app.state::<SettingsStore>().update(|s| {
            s.window.dock.edge = edge;
            s.window.dock.offset = offset;
            s.window.dock.monitor = name;
        });
        self.mark_programmatic();
        self.apply_dock(app, &window)?;
        self.publish(app);
        Ok(())
    }

    /// Minimizes to the taskbar. Playback isn't touched: players keep running while
    /// minimized, as they do while hidden.
    pub fn minimize(&self, app: &AppHandle) -> AppResult<()> {
        main_window(app)?.minimize()?;
        Ok(())
    }

    /// Fills the monitor for watching video. Only from the floating layout, and the
    /// floating rectangle isn't overwritten while fullscreen.
    pub fn set_fullscreen(&self, app: &AppHandle, value: bool) -> AppResult<()> {
        let window = main_window(app)?;
        {
            let mut inner = self.inner.lock().unwrap();
            if value && inner.layout != Layout::Floating {
                return Err(AppError::new("native", "Full screen is available from the floating window."));
            }
            inner.fullscreen = value;
        }
        self.mark_programmatic();
        window.set_fullscreen(value)?;
        if value {
            window.set_focus()?;
        }
        self.publish(app);
        Ok(())
    }

    pub fn set_always_on_top(&self, app: &AppHandle, value: bool) -> AppResult<()> {
        app.state::<SettingsStore>().update(|s| s.window.always_on_top = value);
        if self.inner.lock().unwrap().layout == Layout::Floating {
            main_window(app)?.set_always_on_top(value)?;
        }
        self.publish(app);
        Ok(())
    }

    pub fn monitors(&self, app: &AppHandle) -> AppResult<Vec<MonitorInfo>> {
        let window = main_window(app)?;
        let screens = monitors(&window)?;
        let current = monitor_for_point(outer_rect(&window)?.center(), &screens.work);
        Ok((0..screens.work.len())
            .map(|i| MonitorInfo {
                name: screens.names[i].clone().unwrap_or_else(|| format!("Display {}", i + 1)),
                width: screens.work[i].w,
                height: screens.work[i].h,
                scale: screens.scale[i],
                current: current == Some(i),
            })
            .collect())
    }
}

/// Draws the main window as glass (the desktop blurred behind it), frosted (tinted by
/// the wallpaper) or solid. The page paints the rest, so solid is just no effect.
pub fn apply_appearance(app: &AppHandle, appearance: Appearance) -> AppResult<()> {
    use tauri::window::{Color, Effect, EffectsBuilder};
    let window = main_window(app)?;
    let effects = match appearance {
        // A dark tint keeps text readable over a bright desktop.
        Appearance::Glass => Some(EffectsBuilder::new().effect(Effect::Acrylic).color(Color(12, 12, 18, 110)).build()),
        Appearance::Frosted => Some(EffectsBuilder::new().effect(Effect::MicaDark).build()),
        Appearance::Solid => None,
    };
    window.set_effects(effects)?;
    Ok(())
}

fn fills_its_monitor(rect: Rect, screens: &Monitors) -> bool {
    let index = monitor_for_point(rect.center(), &screens.work).unwrap_or(screens.primary);
    screens.work.get(index).is_some_and(|work| fills(rect, *work))
}

/// A comfortable size near the right edge of the primary monitor.
fn default_floating(screens: &Monitors) -> Rect {
    let scale = screens.scale.get(screens.primary).copied().unwrap_or(1.0);
    let w = (FLOATING_DEFAULT.0 * scale) as i32;
    let h = (FLOATING_DEFAULT.1 * scale) as i32;
    screens.work.get(screens.primary).map_or(Rect { x: 100, y: 100, w, h }, |work| {
        dock_rect(Edge::Right, Rect { x: work.x + 32, y: work.y + 32, w: work.w - 64, h: work.h - 64 }, (w, h), 1.0)
    })
}

/// Asks the OS rather than `is_focused`, which tracks keyboard focus on the top-level
/// window and goes stale while a child webview holds it.
fn is_foreground(window: &Window) -> bool {
    use windows::Win32::UI::WindowsAndMessaging::GetForegroundWindow;
    window.hwnd().is_ok_and(|hwnd| unsafe { GetForegroundWindow() }.0 == hwnd.0)
}

/// Hands focus back to the app underneath. A handle holding focus would look like
/// the user is typing into the dock, which keeps the dock open once it's expanded.
/// This runs on the main thread so it follows the window operations already queued.
fn release_focus(window: &Window) {
    use windows::Win32::Foundation::HWND;
    use windows::Win32::Graphics::Dwm::{DwmGetWindowAttribute, DWMWA_CLOAKED};
    use windows::Win32::UI::WindowsAndMessaging::{
        GetWindow, GetWindowLongW, IsWindowVisible, SetForegroundWindow, GWL_EXSTYLE, GW_HWNDNEXT, WS_EX_TOOLWINDOW,
    };
    let Ok(hwnd) = window.hwnd() else { return };
    let raw = hwnd.0 as isize;
    let focused = window.clone();
    let _ = window.run_on_main_thread(move || {
        if !is_foreground(&focused) {
            return;
        }
        let mut next = HWND(raw as *mut _);
        // Z-order holds many windows that can't take focus: hidden, tool or cloaked ones.
        while let Ok(candidate) = unsafe { GetWindow(next, GW_HWNDNEXT) } {
            next = candidate;
            let mut cloaked = 0u32;
            let usable = unsafe {
                IsWindowVisible(candidate).as_bool()
                    && (GetWindowLongW(candidate, GWL_EXSTYLE) as u32 & WS_EX_TOOLWINDOW.0) == 0
                    && DwmGetWindowAttribute(candidate, DWMWA_CLOAKED, &mut cloaked as *mut _ as *mut _, 4).is_ok()
                    && cloaked == 0
            };
            if usable {
                let _ = unsafe { SetForegroundWindow(candidate) };
                return;
            }
        }
    });
}

/// Windows 11 draws real rounded corners and a shadow on request. No transparent
/// window is needed, which saves compositing work. Windows 10 ignores this.
fn rounded_corners(window: &Window) {
    use windows::Win32::Foundation::HWND;
    use windows::Win32::Graphics::Dwm::{DwmSetWindowAttribute, DWMWA_WINDOW_CORNER_PREFERENCE, DWMWCP_ROUND};
    if let Ok(hwnd) = window.hwnd() {
        let preference = DWMWCP_ROUND;
        let _ = unsafe {
            DwmSetWindowAttribute(
                HWND(hwnd.0),
                DWMWA_WINDOW_CORNER_PREFERENCE,
                &preference as *const _ as *const _,
                std::mem::size_of_val(&preference) as u32,
            )
        };
    }
}
