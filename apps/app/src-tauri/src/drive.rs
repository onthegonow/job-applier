//! Lets `scripts/update-e2e.test.ts` work the UpdateTest build without a window:
//! one command a line on standard input, one `update-state` line for each answer.
//! It is only in debug builds, and only listens in the UpdateTest build and in Job Applier Dev,
//! whose page can then be looked at without showing its window.

use std::io::BufRead;

use serde_json::{json, Value};
use tauri::{AppHandle, LogicalPosition, LogicalSize, Manager};

use crate::{settings, update, window};

pub fn listen(app: &AppHandle) {
    if !update::is_test(app) && !settings::is_dev(app) {
        return;
    }
    let app = app.clone();
    std::thread::spawn(move || {
        for line in std::io::stdin().lock().lines().map_while(Result::ok) {
            match line.trim() {
                "state" => println!("update-state {}", update::state(&app)),
                "check" => tauri::async_runtime::block_on(update::check(&app)),
                "install" => update::install(&app),
                "retry" => drop(update::server_retry(app.clone())),
                "unsaved" => update::update_unsaved(app.clone(), true),
                "saved" => update::update_unsaved(app.clone(), false),
                "quit" => app.exit(0),
                "page" => println!("page {}", page(&app)),
                "reload" => window::reload(&app),
                "show" => window::show(&app),
                line => match (line.split_once(' '), app.get_webview_window("main")) {
                    (Some(("js", script)), Some(window)) => {
                        let _ = window.eval_with_callback(script, |answer| println!("js {answer}"));
                    }
                    (Some(("place", numbers)), Some(window)) => {
                        let at: Vec<f64> = numbers.split(' ').flat_map(str::parse).collect();
                        if let [x, y, width, height] = at[..] {
                            let _ = window.set_position(LogicalPosition::new(x, y));
                            let _ = window.set_size(LogicalSize::new(width, height));
                        }
                    }
                    _ => {}
                },
            }
        }
    });
}

/// What the window holds and where it is.
fn page(app: &AppHandle) -> Value {
    let life = tauri::async_runtime::block_on(window::life(app));
    let main = app.get_webview_window("main");
    let at = main.as_ref().and_then(|main| Some((main.outer_position().ok()?, main.inner_size().ok()?)));
    json!({
        "life": life.map(|life| format!("{life:?}")),
        "state": window::described(app).0,
        "url": main.as_ref().and_then(|main| main.url().ok()),
        "title": main.as_ref().and_then(|main| main.title().ok()),
        "windows": app.webview_windows().len(),
        "visible": main.as_ref().is_some_and(|main| main.is_visible().unwrap_or(true)),
        "focused": main.as_ref().is_some_and(|main| main.is_focused().unwrap_or(true)),
        "at": at.map(|(place, size)| [place.x, place.y, size.width as i32, size.height as i32]),
        "unsaved": update::unsaved(app),
    })
}
