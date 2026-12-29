//! The menu-bar icon. A left click opens the window; a right click shows the menu.
//! The icon says whether something needs the person, work is running or all is quiet.

use std::sync::Mutex;

use serde_json::json;
use tauri::image::Image;
use tauri::menu::{Menu, MenuItem, MenuItemKind, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIcon, TrayIconBuilder, TrayIconEvent};
use tauri::{App, AppHandle, Manager, Wry};

use crate::window::Now;
use crate::{host, settings, update, window};

struct UpdateItem(MenuItem<Wry>);

/// What the server last said. `notify.rs` reads it every few seconds.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Status {
    /// Items in the Needs-you list.
    pub needs: usize,
    pub working: bool,
    /// The person paused all work.
    pub paused: bool,
}

struct Tray {
    icon: TrayIcon<Wry>,
    line: MenuItem<Wry>,
    pause: MenuItem<Wry>,
    /// `None` while no server answers.
    status: Mutex<Option<Status>>,
}

#[derive(Debug, PartialEq)]
enum Drawn {
    Idle,
    Working,
    Needs,
}

/// Something that waits for the person shows before running work.
fn drawn(status: Option<Status>) -> Drawn {
    match status {
        Some(Status { needs: 1.., .. }) => Drawn::Needs,
        Some(Status { working: true, paused: false, .. }) => Drawn::Working,
        _ => Drawn::Idle,
    }
}

fn line(status: Option<Status>) -> String {
    match status {
        None => "Job Applier".into(),
        Some(Status { needs: 1, .. }) => "1 thing needs you".into(),
        Some(Status { needs: needs @ 2.., .. }) => format!("{needs} things need you"),
        Some(Status { paused: true, .. }) => "Paused".into(),
        Some(Status { working: true, .. }) => "Working".into(),
        Some(_) => "All quiet".into(),
    }
}

/// The first line of the menu. Without a server, the dev app says which app it is.
fn first(app: &AppHandle, status: Option<Status>) -> String {
    if status.is_none() && settings::is_dev(app) {
        return app.package_info().name.clone();
    }
    line(status)
}

/// The words beside the icon. They tell the release candidate from the app in daily use.
fn title(candidate: bool, count: Option<String>) -> Option<String> {
    match (candidate, count) {
        (true, Some(count)) => Some(format!("RC {count}")),
        (true, None) => Some("RC".into()),
        (false, count) => count,
    }
}

/// Says in the menu that a version is waiting.
pub fn update(app: &AppHandle, version: Option<String>) {
    let _ = app.state::<UpdateItem>().0.set_text(match version {
        Some(version) => format!("Version {version} available…"),
        None => "Check for updates".into(),
    });
}

/// Draws the icon, the count beside it and the first lines of the menu.
pub fn show(app: &AppHandle, status: Option<Status>) {
    let tray = app.state::<Tray>();
    if std::mem::replace(&mut *tray.status.lock().unwrap(), status) == status {
        return;
    }
    // A template: macOS colors it to suit the menu bar.
    let image: Image<'_> = match drawn(status) {
        Drawn::Idle => tauri::include_image!("icons/tray/idle@2x.png"),
        Drawn::Working => tauri::include_image!("icons/tray/working@2x.png"),
        Drawn::Needs => tauri::include_image!("icons/tray/needs@2x.png"),
    };
    let _ = tray.icon.set_icon_templated(Some(image));
    let count = status.filter(|status| status.needs > 0).map(|status| status.needs.to_string());
    let _ = tray.icon.set_title(title(settings::is_candidate(app), count));
    let name = &app.package_info().name;
    let _ = tray.icon.set_tooltip(Some(match status {
        None => name.clone(),
        status => format!("{name}: {}", line(status)),
    }));
    let _ = tray.line.set_text(first(app, status));
    let _ = tray.pause.set_enabled(status.is_some());
    let _ = tray.pause.set_text(match status {
        Some(Status { paused: true, .. }) => "Resume work",
        _ => "Pause work",
    });
}

/// Pauses all work, or lets it start again. A step that has started always finishes.
async fn toggle(app: &AppHandle) {
    let known = *app.state::<Tray>().status.lock().unwrap();
    let (Now::Ready(server), Some(status)) = (window::now(app), known) else {
        return;
    };
    let ask = json!({ "paused": !status.paused });
    if let Ok(answer) = host::post(app, &server, "/editor/pause/set", ask).await {
        if let Some(paused) = answer["person"].as_bool() {
            show(app, Some(Status { paused, ..status }));
        }
    }
}

/// View > Reload, in Job Applier Dev only. The other menus are the ones Tauri makes.
fn add_reload(app: &App) -> tauri::Result<()> {
    let menu = Menu::default(app.handle())?;
    let reload = MenuItem::with_id(app, "reload", "Reload", true, Some("CmdOrCtrl+R"))?;
    for item in menu.items()? {
        if let MenuItemKind::Submenu(view) = item {
            if view.text()? == "View" {
                view.insert(&reload, 0)?;
            }
        }
    }
    app.set_menu(menu)?;
    app.on_menu_event(|app, event| {
        if event.id() == "reload" {
            window::reload(app);
        }
    });
    Ok(())
}

pub fn add(app: &App) -> tauri::Result<()> {
    if settings::is_dev(app.handle()) {
        add_reload(app)?;
    }
    let line = MenuItem::with_id(app, "line", first(app.handle(), None), false, None::<&str>)?;
    let pause = MenuItem::with_id(app, "pause", "Pause work", false, None::<&str>)?;
    let open = MenuItem::with_id(app, "open", "Open", true, None::<&str>)?;
    let updates = MenuItem::with_id(app, "updates", "Check for updates", true, None::<&str>)?;
    app.manage(UpdateItem(updates.clone()));
    let quit = MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?;
    let rule = PredefinedMenuItem::separator(app)?;
    // A template: macOS colors it to suit the menu bar.
    let name = app.package_info().name.clone();
    let mut icon = TrayIconBuilder::new();
    if let Some(title) = title(settings::is_candidate(app.handle()), None) {
        icon = icon.title(title);
    }
    let icon = icon
        .icon_templated(tauri::include_image!("icons/tray/idle@2x.png"))
        .tooltip(name)
        .menu(&Menu::with_items(app, &[&line, &open, &pause, &rule, &updates, &quit])?)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id().as_ref() {
            "open" => window::show(app),
            "pause" => {
                let app = app.clone();
                tauri::async_runtime::spawn(async move { toggle(&app).await });
            }
            "updates" => {
                window::updates(app);
                let app = app.clone();
                tauri::async_runtime::spawn(async move { update::check(&app).await });
            }
            "quit" => app.exit(0),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                window::show(tray.app_handle());
            }
        })
        .build(app)?;
    app.manage(Tray { icon, line, pause, status: Mutex::new(None) });
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_icon_says_what_needs_the_person_before_what_runs() {
        let quiet = Status { needs: 0, working: false, paused: false };
        for (status, icon, words) in [
            (None, Drawn::Idle, "Job Applier"),
            (Some(quiet), Drawn::Idle, "All quiet"),
            (Some(Status { working: true, ..quiet }), Drawn::Working, "Working"),
            (Some(Status { needs: 1, working: true, ..quiet }), Drawn::Needs, "1 thing needs you"),
            (Some(Status { needs: 3, paused: true, ..quiet }), Drawn::Needs, "3 things need you"),
            // Paused work is not running, whatever is still counted.
            (Some(Status { working: true, paused: true, ..quiet }), Drawn::Idle, "Paused"),
        ] {
            assert_eq!(drawn(status), icon, "{status:?}");
            assert_eq!(line(status), words, "{status:?}");
        }
        let two = || Some("2".to_string());
        assert_eq!([title(false, None), title(false, two())], [None, two()]);
        assert_eq!([title(true, None), title(true, two())], [Some("RC".into()), Some("RC 2".into())]);
    }
}
