//! Pure window-size policy for the desktop shell (no Tauri types, so it is unit-testable anywhere).
//! Main window: maximised on first launch, then the last restored rectangle, unless it is off-screen.
//! Pop-outs without an explicit size in `window.open` features: a share of the monitor work area.

use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Rect {
    pub x: i32,
    pub y: i32,
    pub w: u32,
    pub h: u32,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct SavedWindow {
    pub rect: Rect,
    pub maximized: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum MainPlan {
    Maximized,
    Restore(Rect),
}

pub const MIN_MAIN: (u32, u32) = (1024, 700);
/// Part of the title-bar strip that must stay on some monitor for a saved rectangle to count as reachable.
const GRAB_W: i64 = 120;
const GRAB_H: i64 = 40;

fn overlap(a: (i64, i64, i64, i64), b: (i64, i64, i64, i64)) -> (i64, i64) {
    let w = (a.0 + a.2).min(b.0 + b.2) - a.0.max(b.0);
    let h = (a.1 + a.3).min(b.1 + b.3) - a.1.max(b.1);
    (w.max(0), h.max(0))
}

pub fn plan_main_window(saved: Option<SavedWindow>, monitors: &[Rect]) -> MainPlan {
    let Some(s) = saved else { return MainPlan::Maximized };
    if s.maximized {
        return MainPlan::Maximized;
    }
    let r = s.rect;
    let strip = (r.x as i64, r.y as i64, r.w as i64, GRAB_H);
    let reachable = monitors.iter().any(|m| {
        let (w, h) = overlap(strip, (m.x as i64, m.y as i64, m.w as i64, m.h as i64));
        w >= GRAB_W.min(r.w as i64) && h >= GRAB_H
    });
    if !reachable {
        return MainPlan::Maximized;
    }
    MainPlan::Restore(Rect { w: r.w.max(MIN_MAIN.0), h: r.h.max(MIN_MAIN.1), ..r })
}

pub const POPOUT_MIN: (f64, f64) = (1100.0, 760.0);

/// Logical size and top-left for a pop-out with no requested size: 70% x 80% of the work area,
/// at least 1100x760, never larger than the work area, centred over `parent` (or the work area).
pub fn popout_rect(work: (f64, f64, f64, f64), parent: Option<(f64, f64, f64, f64)>) -> (f64, f64, f64, f64) {
    let (wx, wy, ww, wh) = work;
    let w = (ww * 0.70).max(POPOUT_MIN.0).min(ww);
    let h = (wh * 0.80).max(POPOUT_MIN.1).min(wh);
    let (px, py, pw, ph) = parent.unwrap_or(work);
    let x = (px + (pw - w) / 2.0).clamp(wx, (wx + ww - w).max(wx));
    let y = (py + (ph - h) / 2.0).clamp(wy, (wy + wh - h).max(wy));
    (w, h, x, y)
}

#[cfg(test)]
mod tests {
    use super::*;
    const M1: Rect = Rect { x: 0, y: 0, w: 1920, h: 1080 };
    const M2: Rect = Rect { x: 1920, y: 0, w: 2560, h: 1440 };
    fn saved(x: i32, y: i32, w: u32, h: u32, maximized: bool) -> Option<SavedWindow> {
        Some(SavedWindow { rect: Rect { x, y, w, h }, maximized })
    }

    #[test]
    fn first_launch_and_maximized_state_maximise() {
        assert_eq!(plan_main_window(None, &[M1]), MainPlan::Maximized);
        assert_eq!(plan_main_window(saved(10, 10, 1500, 900, true), &[M1]), MainPlan::Maximized);
    }
    #[test]
    fn restores_a_reachable_rectangle() {
        let r = Rect { x: 100, y: 80, w: 1500, h: 900 };
        assert_eq!(plan_main_window(saved(100, 80, 1500, 900, false), &[M1]), MainPlan::Restore(r));
        // lives on the second monitor
        assert!(matches!(plan_main_window(saved(2000, 50, 1400, 900, false), &[M1, M2]), MainPlan::Restore(_)));
    }
    #[test]
    fn off_screen_falls_back_to_maximized() {
        assert_eq!(plan_main_window(saved(5000, 50, 1400, 900, false), &[M1]), MainPlan::Maximized);
        // second monitor unplugged
        assert_eq!(plan_main_window(saved(2100, 50, 1400, 900, false), &[M1]), MainPlan::Maximized);
        assert_eq!(plan_main_window(saved(100, -900, 1400, 900, false), &[M1]), MainPlan::Maximized);
        assert_eq!(plan_main_window(saved(100, 100, 1400, 900, false), &[]), MainPlan::Maximized);
    }
    #[test]
    fn saved_smaller_than_minimum_is_raised() {
        assert_eq!(
            plan_main_window(saved(0, 0, 600, 400, false), &[M1]),
            MainPlan::Restore(Rect { x: 0, y: 0, w: 1024, h: 700 })
        );
    }

    fn work(w: f64, h: f64) -> (f64, f64, f64, f64) { (0.0, 0.0, w, h) }
    #[test]
    fn popout_scales_with_the_monitor() {
        let (w, h, ..) = popout_rect(work(1920.0, 1040.0), None);
        assert_eq!((w, h), (1344.0, 832.0));
        let (w, h, ..) = popout_rect(work(3840.0, 2100.0), None);
        assert_eq!((w, h), (2688.0, 1680.0));
    }
    #[test]
    fn popout_on_small_laptops_hits_the_floor_then_the_work_area() {
        let (w, h, ..) = popout_rect(work(1440.0, 860.0), None);
        assert_eq!((w, h), (1100.0, 760.0));
        let (w, h, x, y) = popout_rect(work(1280.0, 680.0), None);
        assert_eq!((w, h, x, y), (1100.0, 680.0, 90.0, 0.0));
    }
    #[test]
    fn popout_ultrawide_and_second_monitor_stay_on_their_monitor() {
        let (w, h, x, _) = popout_rect(work(5120.0, 1400.0), None);
        assert_eq!((w, h, x), (3584.0, 1120.0, 768.0));
        // parent window straddles the right edge of monitor 2: popout is pulled back inside
        let w2 = (1920.0, 0.0, 2560.0, 1400.0);
        let (w, _, x, _) = popout_rect(w2, Some((4000.0, 100.0, 1200.0, 800.0)));
        assert!(x >= 1920.0 && x + w <= 4480.0);
    }
}
