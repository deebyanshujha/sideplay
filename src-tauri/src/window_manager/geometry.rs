//! Pure screen arithmetic, in physical pixels, kept apart from the windowing
//! calls so multi-monitor layouts can be tested without having the monitors.

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
pub struct Rect {
    pub x: i32,
    pub y: i32,
    pub w: i32,
    pub h: i32,
}

impl Rect {
    pub fn right(&self) -> i32 {
        self.x + self.w
    }
    pub fn bottom(&self) -> i32 {
        self.y + self.h
    }
    pub fn center(&self) -> (i32, i32) {
        (self.x + self.w / 2, self.y + self.h / 2)
    }
    pub fn contains(&self, (px, py): (i32, i32)) -> bool {
        px >= self.x && px < self.right() && py >= self.y && py < self.bottom()
    }
    fn overlap(&self, other: &Rect) -> (i32, i32) {
        (
            (self.right().min(other.right()) - self.x.max(other.x)).max(0),
            (self.bottom().min(other.bottom()) - self.y.max(other.y)).max(0),
        )
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase")]
pub enum Edge {
    Left,
    #[default]
    Right,
    Top,
    Bottom,
}

impl Edge {
    pub fn is_vertical(self) -> bool {
        matches!(self, Edge::Left | Edge::Right)
    }
}

/// The index of the work area containing `point`, or the closest one when the
/// point falls in a gap between monitors.
pub fn monitor_for_point(point: (i32, i32), work_areas: &[Rect]) -> Option<usize> {
    if let Some(i) = work_areas.iter().position(|w| w.contains(point)) {
        return Some(i);
    }
    let distance = |w: &Rect| {
        let dx = (w.x - point.0).max(point.0 - w.right()).max(0) as i64;
        let dy = (w.y - point.1).max(point.1 - w.bottom()).max(0) as i64;
        dx * dx + dy * dy
    };
    (0..work_areas.len()).min_by_key(|&i| distance(&work_areas[i]))
}

/// Keeps a restored window reachable. If a monitor was unplugged or the window
/// barely overlaps any screen, it moves to the centre of `work_areas[fallback]`.
/// It also shrinks to fit, so the title bar can't end up off-screen.
pub fn ensure_visible(rect: Rect, work_areas: &[Rect], fallback: usize) -> Rect {
    const MIN_VISIBLE: i32 = 80;
    let Some(fallback_area) = work_areas.get(fallback).or(work_areas.first()) else {
        return rect;
    };
    let reachable = work_areas.iter().find(|work| {
        let (ox, oy) = rect.overlap(work);
        // The title bar sits at the top, so it specifically must be on screen.
        ox >= MIN_VISIBLE.min(rect.w) && oy > 0 && rect.y >= work.y && rect.y < work.bottom()
    });
    match reachable {
        Some(work) => Rect {
            w: rect.w.min(work.w),
            h: rect.h.min(work.h),
            ..rect
        },
        None => {
            let w = rect.w.min(fallback_area.w);
            let h = rect.h.min(fallback_area.h);
            Rect {
                x: fallback_area.x + (fallback_area.w - w) / 2,
                y: fallback_area.y + (fallback_area.h - h) / 2,
                w,
                h,
            }
        }
    }
}

/// Moves a rectangle the least distance that puts all of it inside `work`, shrinking
/// it only if it can't fit. For small windows that must be fully on screen.
pub fn fit_inside(rect: Rect, work: Rect) -> Rect {
    let w = rect.w.min(work.w);
    let h = rect.h.min(work.h);
    Rect {
        x: rect.x.clamp(work.x, work.right() - w),
        y: rect.y.clamp(work.y, work.bottom() - h),
        w,
        h,
    }
}

/// Whether a window covers (nearly) the whole work area, as a maximized window or a
/// full-screen snap does. A companion window shouldn't, unless the user allows it.
pub fn fills(rect: Rect, work: Rect) -> bool {
    let (w, h) = rect.overlap(&work);
    w * 10 >= work.w * 9 && h * 10 >= work.h * 9
}

/// The largest an expanded dock may be: a panel beside the desktop, never over all of it.
pub fn dock_panel_limit(size: (i32, i32), work: Rect) -> (i32, i32) {
    (size.0.min(work.w * 6 / 10), size.1.min(work.h * 85 / 100))
}

/// Places a window of `size` flush with `edge` of the work area. Using the work
/// area rather than the full monitor is what keeps it off the taskbar.
pub fn dock_rect(edge: Edge, work: Rect, size: (i32, i32), offset: f64) -> Rect {
    let w = size.0.min(work.w);
    let h = size.1.min(work.h);
    let offset = offset.clamp(0.0, 1.0);
    let along = |space: i32| (space as f64 * offset).round() as i32;
    match edge {
        Edge::Left => Rect { x: work.x, y: work.y + along(work.h - h), w, h },
        Edge::Right => Rect { x: work.right() - w, y: work.y + along(work.h - h), w, h },
        Edge::Top => Rect { x: work.x + along(work.w - w), y: work.y, w, h },
        Edge::Bottom => Rect { x: work.x + along(work.w - w), y: work.bottom() - h, w, h },
    }
}

/// The edge of the work area closest to `point`.
pub fn nearest_edge(point: (i32, i32), work: Rect) -> Edge {
    let candidates = [
        (point.0 - work.x, Edge::Left),
        (work.right() - point.0, Edge::Right),
        (point.1 - work.y, Edge::Top),
        (work.bottom() - point.1, Edge::Bottom),
    ];
    candidates.iter().min_by_key(|(d, _)| *d).map(|(_, e)| *e).unwrap_or_default()
}

/// The inverse of `dock_rect`: how far along `edge` a rectangle sits.
pub fn offset_along_edge(rect: Rect, edge: Edge, work: Rect) -> f64 {
    let (position, space) = if edge.is_vertical() {
        (rect.y - work.y, work.h - rect.h)
    } else {
        (rect.x - work.x, work.w - rect.w)
    };
    if space <= 0 {
        0.5
    } else {
        (position as f64 / space as f64).clamp(0.0, 1.0)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Primary 1920x1080 with a 48px taskbar, plus a monitor to the left of it,
    /// which is what gives Windows its negative coordinates.
    const PRIMARY: Rect = Rect { x: 0, y: 0, w: 1920, h: 1032 };

    #[test]
    fn only_covering_the_whole_work_area_counts_as_filling() {
        // A maximized window overhangs the work area by its invisible border.
        assert!(fills(Rect { x: -8, y: -8, w: 1936, h: 1048 }, PRIMARY));
        assert!(fills(Rect { x: 0, y: 0, w: 1800, h: 1000 }, PRIMARY));
        assert!(!fills(Rect { x: 0, y: 0, w: 960, h: 1032 }, PRIMARY), "a half-screen snap is fine");
        assert!(!fills(Rect { x: 1400, y: 0, w: 520, h: 1032 }, PRIMARY), "full height alone is fine");
        assert!(!fills(Rect { x: 100, y: 100, w: 420, h: 660 }, PRIMARY));
    }

    #[test]
    fn an_expanded_dock_stays_a_panel() {
        // The real case: a dock saved at 1938x1038 on a 1920x1032 work area.
        assert_eq!(dock_panel_limit((1938, 1038), PRIMARY), (1152, 877));
        assert_eq!(dock_panel_limit((500, 800), PRIMARY), (500, 800), "normal sizes are untouched");
    }
    const LEFT: Rect = Rect { x: -2560, y: -200, w: 2560, h: 1440 };

    #[test]
    fn finds_monitor_with_negative_coordinates() {
        let areas = [PRIMARY, LEFT];
        assert_eq!(monitor_for_point((100, 100), &areas), Some(0));
        assert_eq!(monitor_for_point((-100, 100), &areas), Some(1));
    }

    #[test]
    fn point_in_a_gap_picks_the_closest_monitor() {
        // The taskbar strip of the primary monitor is in no work area.
        assert_eq!(monitor_for_point((500, 1060), &[PRIMARY, LEFT]), Some(0));
        assert_eq!(monitor_for_point((0, 0), &[]), None);
    }

    #[test]
    fn visible_window_is_left_alone() {
        let r = Rect { x: 100, y: 100, w: 420, h: 660 };
        assert_eq!(ensure_visible(r, &[PRIMARY], 0), r);
    }

    #[test]
    fn window_on_unplugged_monitor_returns_to_fallback() {
        let r = Rect { x: -2000, y: 100, w: 420, h: 660 };
        let fixed = ensure_visible(r, &[PRIMARY], 0);
        assert!(PRIMARY.contains((fixed.x, fixed.y)));
        assert_eq!((fixed.w, fixed.h), (420, 660));
    }

    #[test]
    fn title_bar_above_the_screen_is_rescued() {
        let r = Rect { x: 100, y: -300, w: 420, h: 660 };
        let fixed = ensure_visible(r, &[PRIMARY], 0);
        assert!(fixed.y >= 0);
    }

    #[test]
    fn oversized_window_shrinks_to_the_screen() {
        let r = Rect { x: 0, y: 0, w: 4000, h: 3000 };
        let fixed = ensure_visible(r, &[PRIMARY], 0);
        assert_eq!((fixed.w, fixed.h), (1920, 1032));
    }

    #[test]
    fn window_spanning_two_monitors_stays_put() {
        let r = Rect { x: -200, y: 100, w: 420, h: 660 };
        assert_eq!(ensure_visible(r, &[PRIMARY, LEFT], 0), r);
    }

    #[test]
    fn no_monitors_leaves_the_rect_unchanged() {
        let r = Rect { x: 5, y: 5, w: 10, h: 10 };
        assert_eq!(ensure_visible(r, &[], 0), r);
    }

    #[test]
    fn fit_inside_pulls_a_window_back_on_screen() {
        // A saved corner position, then a mini layout wider than the one it was saved for.
        let r = Rect { x: 1420, y: 760, w: 600, h: 270 };
        assert_eq!(fit_inside(r, PRIMARY), Rect { x: 1320, y: 760, w: 600, h: 270 });
        let off_left = Rect { x: -3000, y: 0, w: 480, h: 216 };
        assert_eq!(fit_inside(off_left, LEFT).x, -2560);
        let r = Rect { x: 10, y: 20, w: 300, h: 100 };
        assert_eq!(fit_inside(r, PRIMARY), r);
        let huge = Rect { x: 0, y: 0, w: 5000, h: 5000 };
        assert_eq!(fit_inside(huge, PRIMARY), PRIMARY);
    }

    #[test]
    fn dock_is_flush_with_each_edge() {
        let size = (20, 100);
        assert_eq!(dock_rect(Edge::Left, PRIMARY, size, 0.0), Rect { x: 0, y: 0, w: 20, h: 100 });
        assert_eq!(dock_rect(Edge::Right, PRIMARY, size, 0.0).right(), 1920);
        assert_eq!(dock_rect(Edge::Top, PRIMARY, (100, 20), 0.0).y, 0);
    }

    #[test]
    fn bottom_dock_stays_above_the_taskbar() {
        let r = dock_rect(Edge::Bottom, PRIMARY, (100, 20), 0.5);
        assert_eq!(r.bottom(), 1032);
    }

    #[test]
    fn dock_works_on_a_secondary_monitor() {
        let r = dock_rect(Edge::Left, LEFT, (400, 640), 1.0);
        assert_eq!(r.x, -2560);
        assert_eq!(r.bottom(), LEFT.bottom());
    }

    #[test]
    fn dock_clamps_to_small_work_area_and_bad_offset() {
        let small = Rect { x: 0, y: 0, w: 300, h: 300 };
        let r = dock_rect(Edge::Right, small, (400, 640), 9.0);
        assert_eq!(r, Rect { x: 0, y: 0, w: 300, h: 300 });
    }

    #[test]
    fn nearest_edge_picks_correctly() {
        assert_eq!(nearest_edge((10, 500), PRIMARY), Edge::Left);
        assert_eq!(nearest_edge((1900, 500), PRIMARY), Edge::Right);
        assert_eq!(nearest_edge((900, 5), PRIMARY), Edge::Top);
        assert_eq!(nearest_edge((900, 1020), PRIMARY), Edge::Bottom);
        assert_eq!(nearest_edge((-2550, 300), LEFT), Edge::Left);
    }

    #[test]
    fn offset_round_trips_through_dock_rect() {
        let placed = dock_rect(Edge::Right, PRIMARY, (20, 100), 0.25);
        let offset = offset_along_edge(placed, Edge::Right, PRIMARY);
        assert!((offset - 0.25).abs() < 0.01);
        let top = dock_rect(Edge::Top, LEFT, (100, 20), 0.75);
        assert!((offset_along_edge(top, Edge::Top, LEFT) - 0.75).abs() < 0.01);
    }

    #[test]
    fn offset_of_window_filling_the_edge_is_centered() {
        let r = Rect { x: 0, y: 0, w: 20, h: 1032 };
        assert_eq!(offset_along_edge(r, Edge::Left, PRIMARY), 0.5);
    }
}
