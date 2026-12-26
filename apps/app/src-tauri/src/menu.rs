//! The menu-bar icon. A left click opens the window; a right click shows the menu.

use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{App, AppHandle, Manager, Wry};

use crate::{update, window};

struct UpdateItem(MenuItem<Wry>);

/// Says in the menu that a version is waiting.
pub fn update(app: &AppHandle, version: Option<String>) {
    let _ = app.state::<UpdateItem>().0.set_text(match version {
        Some(version) => format!("Version {version} available…"),
        None => "Check for updates".into(),
    });
}

pub fn add(app: &App) -> tauri::Result<()> {
    let open = MenuItem::with_id(app, "open", "Open", true, None::<&str>)?;
    let updates = MenuItem::with_id(app, "updates", "Check for updates", true, None::<&str>)?;
    app.manage(UpdateItem(updates.clone()));
    let quit = MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?;
    // A template: macOS colors it to suit the menu bar.
    TrayIconBuilder::new()
        .icon(tauri::include_image!("icons/tray/idle@2x.png"))
        .icon_as_template(true)
        .tooltip("Job Applier")
        .menu(&Menu::with_items(app, &[&open, &updates, &quit])?)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id().as_ref() {
            "open" => window::show(app),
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
    Ok(())
}
