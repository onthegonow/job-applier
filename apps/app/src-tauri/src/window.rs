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

/// Added to the window before the page's own scripts.
const LINKS: &str = include_str!("links.js");

#[derive(Debug, PartialEq)]
enum Route {
    /// Shown in the app window.
    Load,
    /// Handed to the default browser.
    Browser,
    Block,
}

/// The window shows the server's own pages, at its exact origin, and nothing
/// else from the network. Without a server it shows the bundled message page.
/// WebKit asks this about frames and new-window links too.
fn route(url: &Url, server: Option<&Url>) -> Route {
    let own = match url.scheme() {
        "about" => matches!(url.path(), "blank" | "srcdoc"),
        "tauri" => server.is_none() && url.host_str() == Some("localhost"),
        _ => server.is_some_and(|server| server.origin() == url.origin()),
    };
    match url.scheme() {
        _ if own => Route::Load,
        "http" | "https" | "mailto" => Route::Browser,
        _ => Route::Block,
    }
}

fn browse(url: &Url) {
    let _ = std::process::Command::new("/usr/bin/open")
        .arg(url.as_str())
        .spawn();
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

/// `JOB_APPLIER_TEST_WINDOW=x,y` opens the window there without taking the focus,
/// so that a signed release can be checked while someone is using the Mac.
pub fn test_position() -> Option<(f64, f64)> {
    let place = std::env::var("JOB_APPLIER_TEST_WINDOW").ok()?;
    let (x, y) = place.split_once(',')?;
    Some((x.parse().ok()?, y.parse().ok()?))
}

/// Brings the window to the front, opening it first if it was closed.
pub fn show(app: &AppHandle) {
    if crate::no_window() {
        return;
    }
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
        return;
    }
    let (url, server, script) = match &*app.state::<Shell>().page.lock().unwrap() {
        Page::Starting => return,
        Page::Ready(url) => (
            WebviewUrl::External(url.clone()),
            Some(url.clone()),
            String::new(),
        ),
        Page::Failed(message) => (
            WebviewUrl::App("index.html".into()),
            None,
            message_script(message),
        ),
    };
    let downloads = app.path().download_dir().ok();
    let mut builder = WebviewWindowBuilder::new(app, "main", url)
        .title("Job Applier")
        .inner_size(1200.0, 800.0)
        .initialization_script(LINKS)
        .initialization_script(script)
        .on_navigation(move |url| match route(url, server.as_ref()) {
            Route::Load => true,
            Route::Browser => {
                browse(url);
                false
            }
            Route::Block => false,
        })
        // Only a new window for an address the window may show gets this far:
        // one of the server's own pages goes to the browser too.
        .on_new_window(|url, _| {
            if matches!(url.scheme(), "http" | "https") {
                browse(&url);
            }
            NewWindowResponse::Deny
        })
        // The webview has nowhere to put a download without this.
        .on_download(move |_, event| {
            if let (DownloadEvent::Requested { destination, .. }, Some(folder)) =
                (event, &downloads)
            {
                if let Some(name) = destination.file_name() {
                    *destination = unused(folder, Path::new(name));
                }
            }
            true
        });
    let place = test_position();
    if let Some((x, y)) = place {
        builder = builder.position(x, y).focused(false);
    }
    // Again once it is on that screen: macOS first keeps a strip of it on the main one.
    let built = builder.build().and_then(|window| match place {
        Some((x, y)) => window.set_position(tauri::LogicalPosition::new(x, y)),
        None => Ok(()),
    });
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

#[cfg(test)]
mod tests {
    use super::*;

    fn routed(url: &str, server: Option<&str>) -> Route {
        let server = server.map(|server| server.parse().unwrap());
        route(&url.parse().unwrap(), server.as_ref())
    }

    #[test]
    fn only_the_server_s_exact_origin_loads_in_the_window() {
        let server = Some("http://127.0.0.1:4567/app");
        for url in [
            "http://127.0.0.1:4567/app/resume?jobId=1",
            "blob:http://127.0.0.1:4567/1234",
            "about:blank",
            "about:srcdoc",
        ] {
            assert_eq!(routed(url, server), Route::Load, "{url}");
        }
        for url in [
            "http://127.0.0.1:4568/",
            "http://127.0.0.1:7104/app",
            "http://localhost:4567/",
            "https://127.0.0.1:4567/",
            "https://example.org/job",
            "mailto:person@example.org",
        ] {
            assert_eq!(routed(url, server), Route::Browser, "{url}");
        }
        for url in [
            "file:///etc/hosts",
            "data:text/html,x",
            "javascript:void(0)",
            "tel:123",
            "tauri://localhost/index.html",
        ] {
            assert_eq!(routed(url, server), Route::Block, "{url}");
        }
    }

    #[test]
    fn without_a_server_only_the_bundled_message_page_loads() {
        assert_eq!(routed("tauri://localhost/index.html", None), Route::Load);
        assert_eq!(routed("http://127.0.0.1:4567/", None), Route::Browser);
    }
}
