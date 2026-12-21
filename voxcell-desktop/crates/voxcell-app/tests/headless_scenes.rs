//! P4-04 app-level integration: the real voxcell-ui render fns boot every
//! spec §9 scene headlessly through rune's Runtime without panics, expose a
//! named AccessKit chrome, and honor the 900px thread drawer boundary.
//! Deep audits (clipping/contrast/motion/budget) live in voxcell-uphill.

use rune::{Cx, El, Env, Runtime};
use voxcell_core::ActiveView;
use voxcell_ui::{AppState, VoxcellTheme, render_main_window, render_phone_widget};

/// Wrap the 3-arg phone view fn into rune's 2-arg root signature.
fn render_phone_root(state: &AppState, cx: &mut Cx<AppState>) -> El {
    let theme = VoxcellTheme::from_config(&state.ui_config);
    render_phone_widget(state, &theme, cx)
}

fn boot_main(preset: &str, size: (f32, f32)) -> Runtime<AppState> {
    let mut s = AppState::new();
    s.apply_scene_preset(preset);
    let mut rt = Runtime::new(s, render_main_window, size, Env::new(true, 1.0));
    rt.frame(0.0);
    rt.frame(0.016);
    rt
}

#[test]
fn all_main_scenes_boot_and_expose_named_navigation() {
    for preset in ["idle", "working", "attention", "speaking", "canvas", "thread", "queue", "cli", "settings"] {
        let mut rt = boot_main(preset, (1280.0, 800.0));
        if preset == "settings" {
            // The preset opens the modal dialog: background chrome is inert
            // (correct modal a11y), so assert the dialog itself is exposed,
            // then close it and check the nav chrome underneath.
            let a11y = rt.accessibility_json().to_string();
            assert!(a11y.contains("Settings"), "settings dialog exposed in AccessKit tree");
            assert!(rt.find("settings-dialog").is_some());
            rt.update(|s, _tx| s.settings_open = false);
            rt.frame(0.016);
            rt.settle_all();
            rt.frame(0.016);
        }
        let a11y = rt.accessibility_json().to_string();
        for tab in ["Home", "Canvas", "Thread", "Queue", "CLI"] {
            assert!(a11y.contains(tab), "{preset}: nav tab {tab} missing from AccessKit tree");
        }
        assert!(rt.find("top-header").is_some(), "{preset}: titlebar present");
        assert!(rt.find("main-pane").is_some(), "{preset}: main pane present");
    }
}

#[test]
fn phone_widget_scene_boots_at_320x420() {
    let mut s = AppState::new();
    s.apply_scene_preset("phone");
    let mut rt = Runtime::new(s, render_phone_root, (320.0, 420.0), Env::new(true, 1.0));
    rt.frame(0.0);
    rt.frame(0.016);
    assert!(rt.find("phone-widget-window").is_some());
    assert!(rt.find("phone-controls").is_some());
    let portrait = rt.elements().into_iter()
        .find(|e| e.key.as_deref() == Some("phone-portrait-box"))
        .expect("phone portrait box");
    assert!(portrait.target[2] > 100.0 && portrait.target[3] > 100.0);
}

#[test]
fn thread_drawer_split_and_overlay_boundary_integration() {
    // >=900px stage: split dock shrinks the transcript.
    let mut s = AppState::new();
    s.apply_scene_preset("thread");
    s.ui_config.sidebar_width = 380.0; // 1280 - 380 = 900
    let mut rt = Runtime::new(s, render_main_window, (1280.0, 800.0), Env::new(true, 1.0));
    rt.frame(0.0);
    rt.frame(0.016);
    let (tx, ty) = rt.find("thread-tasks-toggle").expect("tasks toggle");
    rt.pointer_down(tx, ty);
    rt.pointer_up(tx, ty);
    rt.frame(0.016);
    rt.settle_all();
    rt.frame(0.016);
    assert!(rt.state.thread_tasks_open);
    assert!(rt.find("thread-tasks-drawer").is_some());
    assert!(rt.find("thread-tasks-overlay").is_none(), "split mode has no overlay wrapper");

    // <900px stage: overlay floats without resizing the transcript.
    let mut s2 = AppState::new();
    s2.apply_scene_preset("thread");
    s2.ui_config.sidebar_width = 380.0; // 1279 - 380 = 899
    let mut rt2 = Runtime::new(s2, render_main_window, (1279.0, 800.0), Env::new(true, 1.0));
    rt2.frame(0.0);
    rt2.frame(0.016);
    let pane_before = rt2.elements().into_iter()
        .find(|e| e.key.as_deref() == Some("main-pane")).unwrap().target[2];
    let (tx2, ty2) = rt2.find("thread-tasks-toggle").expect("tasks toggle");
    rt2.pointer_down(tx2, ty2);
    rt2.pointer_up(tx2, ty2);
    rt2.frame(0.016);
    rt2.settle_all();
    rt2.frame(0.016);
    assert!(rt2.find("thread-tasks-overlay").is_some(), "overlay wrapper below 900px");
    let pane_after = rt2.elements().into_iter()
        .find(|e| e.key.as_deref() == Some("main-pane")).unwrap().target[2];
    assert!((pane_after - pane_before).abs() < 2.0, "overlay must not resize transcript");
}

#[test]
fn scene_switching_via_nav_tabs_reaches_every_view() {
    let mut rt = boot_main("idle", (1280.0, 800.0));
    for (key, view) in [
        ("nav-tab-canvas", ActiveView::Canvas),
        ("nav-tab-thread", ActiveView::Thread),
        ("nav-tab-queue", ActiveView::Queue),
        ("nav-tab-cli", ActiveView::Cli),
        ("nav-tab-home", ActiveView::Home),
    ] {
        let (x, y) = rt.find(key).unwrap_or_else(|| panic!("{key} present"));
        rt.pointer_down(x, y);
        rt.pointer_up(x, y);
        rt.frame(0.016);
        assert_eq!(rt.state.active_view, view, "{key} switches view");
    }
}

fn rect_of(rt: &Runtime<AppState>, key: &str) -> [f32; 4] {
    rt.elements()
        .into_iter()
        .find(|e| e.key.as_deref() == Some(key))
        .unwrap_or_else(|| panic!("{key} mounted"))
        .rect
}

fn text_rect(rt: &Runtime<AppState>, label: &str) -> [f32; 4] {
    rt.elements()
        .into_iter()
        .find(|e| e.text.as_deref() == Some(label))
        .unwrap_or_else(|| panic!("{label} label"))
        .rect
}

fn settle(rt: &mut Runtime<AppState>) {
    rt.settle_all();
    for _ in 0..3 {
        rt.frame(0.016);
    }
}

#[test]
fn compact_window_720x520_keeps_home_canvas_and_drawer_on_screen() {
    // Home at the declared minimum window size: compact top bar keeps
    // Settings on screen, the sidebar starts as a closed overlay drawer, and
    // the portrait stage fits between the mode bar and the composer.
    let mut rt = boot_main("idle", (720.0, 520.0));
    settle(&mut rt);
    assert!(rt.find("sidebar").is_none(), "compact sidebar starts closed");
    assert!(rt.find("compact-sidebar-drawer").is_none());
    assert!(rt.find("workspace-title").is_none(), "wordmark hidden in compact bar");
    let stage = rect_of(&rt, "home-portrait-stage");
    let mode = rect_of(&rt, "home-stage-controls");
    let composer = rect_of(&rt, "home-composer");
    assert!(stage[1] >= mode[1] + mode[3] - 0.5, "stage clears mode bar: stage={stage:?} mode={mode:?}");
    assert!(stage[1] + stage[3] <= composer[1] + 0.5, "stage clears composer: stage={stage:?} composer={composer:?}");
    assert!(stage[2] > 100.0 && stage[3] > 80.0, "stage stays legible after fitting: {stage:?}");
    let settings = text_rect(&rt, "Settings");
    assert!(settings[0] + settings[2] <= 720.0, "Settings inside window: {settings:?}");

    // Top-bar toggle opens the overlay drawer, which fills the body below the bar.
    let toggle = text_rect(&rt, "Show Sidebar");
    let (tx, ty) = (toggle[0] + toggle[2] * 0.5, toggle[1] + toggle[3] * 0.5);
    rt.pointer_down(tx, ty);
    rt.pointer_up(tx, ty);
    settle(&mut rt);
    let drawer = rect_of(&rt, "compact-sidebar-drawer");
    assert!((drawer[0]).abs() < 0.5 && (drawer[1] - 46.0).abs() < 0.5, "drawer at body origin: {drawer:?}");
    assert!((drawer[2] - 296.0).abs() < 0.5 && (drawer[3] - (520.0 - 46.0)).abs() < 0.5, "drawer fills body: {drawer:?}");
    let hide = text_rect(&rt, "Hide Sidebar");
    let (hx, hy) = (hide[0] + hide[2] * 0.5, hide[1] + hide[3] * 0.5);
    rt.pointer_down(hx, hy);
    rt.pointer_up(hx, hy);
    settle(&mut rt);
    assert!(rt.find("compact-sidebar-drawer").is_none(), "drawer closes again");
    assert!(!rt.state.compact_sidebar_open);

    // Canvas at 720x520: the compact toolbar keeps + Add Dot on screen and the
    // fitted nodes stay inside the measured field instead of sliding under the
    // bottom bar.
    let mut rt = boot_main("canvas", (720.0, 520.0));
    settle(&mut rt);
    let field = rect_of(&rt, "canvas-field");
    let add_dot = rect_of(&rt, "canvas-add-dot");
    assert!(add_dot[0] + add_dot[2] <= 720.0, "+ Add Dot inside window: {add_dot:?}");
    for i in 0..rt.state.dots.len() {
        let node = rect_of(&rt, &format!("canvas-node-dot-{i}"));
        assert!(node[0] >= field[0] - 0.5 && node[0] + node[2] <= field[0] + field[2] + 0.5, "node dot-{i} inside field x: node={node:?} field={field:?}");
        assert!(node[1] >= field[1] - 0.5 && node[1] + node[3] <= field[1] + field[3] + 0.5, "node dot-{i} inside field y: node={node:?} field={field:?}");
    }
}
