//! The one app window: the tracker, or a plain message when it cannot start.

use std::path::{Path, PathBuf};
use std::sync::Mutex;

use tauri::webview::{DownloadEvent, NewWindowResponse};
use tauri::{AppHandle, Manager, Url, WebviewUrl, WebviewWindowBuilder};
use tauri_plugin_shell::process::CommandChild;

pub enum Page {
    Starting,
    Ready(Url),
    Failed(String),
}

pub struct Shell {
    pub page: Mutex<Page>,
    pub child: Mutex<Option<CommandChild>>,
}

pub fn ready(app: &AppHandle, url: Url) {
    {
        let mut page = app.state::<Shell>().inner().page.lock().unwrap();
        if !matches!(*page, Page::Starting) {
            return;
        }
        *page = Page::Ready(url);
    }
    show(app);
}

pub fn fail(app: &AppHandle, message: String) {
    eprintln!("{message}");
    let script = message_script(&message);
    *app.state::<Shell>().page.lock().unwrap() = Page::Failed(message);
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.eval(script);
    }
    show(app);
}

/// Brings the window to the front, opening it first if it was closed.
pub fn show(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
        return;
    }
    let (url, script) = match &*app.state::<Shell>().page.lock().unwrap() {
        Page::Starting => return,
        Page::Ready(url) => (WebviewUrl::External(url.clone()), String::new()),
        Page::Failed(message) => (WebviewUrl::App("index.html".into()), message_script(message)),
    };
    let downloads = app.path().download_dir().ok();
    let built = WebviewWindowBuilder::new(app, "main", url)
        .title("Job Applier")
        .inner_size(1200.0, 800.0)
        .initialization_script(script)
        // The webview drops links that ask for a new window and has nowhere to
        // put a download, so hand the first to the browser and save the second.
        .on_new_window(|url, _| {
            if matches!(url.scheme(), "http" | "https" | "mailto") {
                let _ = std::process::Command::new("/usr/bin/open")
                    .arg(url.as_str())
                    .spawn();
            }
            NewWindowResponse::Deny
        })
        .on_download(move |_, event| {
            if let (DownloadEvent::Requested { destination, .. }, Some(folder)) =
                (event, &downloads)
            {
                if let Some(name) = destination.file_name() {
                    *destination = unused(folder, Path::new(name));
                }
            }
            true
        })
        .build();
    if let Err(error) = built {
        eprintln!("could not open the window: {error}");
        app.exit(1);
    }
}

fn message_script(message: &str) -> String {
    let message = serde_json::Value::from(message);
    format!(
        "(()=>{{const show=()=>{{document.body.textContent={message};\
         document.body.style.cssText='font:15px/1.5 -apple-system;padding:40px'}};\
         document.body?show():addEventListener('DOMContentLoaded',show)}})()"
    )
}

/// `name` in `folder`, numbered if a file is already there.
fn unused(folder: &Path, name: &Path) -> PathBuf {
    let stem = name.file_stem().unwrap_or_default().to_string_lossy();
    let extension = name
        .extension()
        .map(|e| format!(".{}", e.to_string_lossy()))
        .unwrap_or_default();
    let mut path = folder.join(name);
    let mut number = 2;
    while path.exists() {
        path = folder.join(format!("{stem} {number}{extension}"));
        number += 1;
    }
    path
}
