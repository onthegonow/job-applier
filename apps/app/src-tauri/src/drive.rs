//! Lets `scripts/update-e2e.test.ts` work the UpdateTest build without a window:
//! one command a line on standard input, one `update-state` line for each answer.
//! It is only in debug builds, and only listens in the UpdateTest build.

use std::io::BufRead;

use tauri::AppHandle;

use crate::update;

pub fn listen(app: &AppHandle) {
    if !update::is_test(app) {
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
                _ => {}
            }
        }
    });
}
