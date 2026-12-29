//! The one app window: the tracker, or the bundled page when there is no server.

use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::Duration;

use tauri::webview::{DownloadEvent, NewWindowResponse};
use tauri::utils::config::BackgroundThrottlingPolicy;
use tauri::{AppHandle, Manager, Url, WebviewUrl, WebviewWindowBuilder};

use crate::{server, settings, update};

#[derive(Clone)]
pub struct Failed {
    /// Safe to put in a bug report. The message is not: it can hold a path.
    code: &'static str,
    message: String,
}

impl Failed {
    pub fn new(code: &'static str, message: impl Into<String>) -> Self {
        Failed { code, message: message.into() }
    }
}

impl From<String> for Failed {
    fn from(message: String) -> Self {
        Failed::new("START_FAILED", message)
    }
}

#[derive(Default)]
enum Page {
    #[default]
    Starting,
    Ready(Url),
    Failed(Failed),
    /// The server is making way for an update.
    Updating,
}

/// The page as others may see it.
pub enum Now {
    Starting,
    Ready(Url),
    Failed,
    Updating,
}

#[derive(Default)]
pub struct Shell {
    page: Mutex<Page>,
    pub server: Mutex<server::Slot>,
    /// The release candidate only: where the newest pages of its server are shown from.
    live: Mutex<Option<Url>>,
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
/// else from the network. `own` holds that address, and in the release candidate the
/// one of its live pages. Without a server it is empty: the window shows the bundled page.
/// WebKit asks this about frames and new-window links too.
fn route(url: &Url, own: &[Url]) -> Route {
    let allowed = match url.scheme() {
        "about" => matches!(url.path(), "blank" | "srcdoc"),
        "tauri" => own.is_empty() && url.host_str() == Some("localhost"),
        _ => own.iter().any(|own| own.origin() == url.origin()),
    };
    match url.scheme() {
        _ if allowed => Route::Load,
        "http" | "https" | "mailto" => Route::Browser,
        _ => Route::Block,
    }
}

pub fn browse(url: &Url) {
    let _ = std::process::Command::new("/usr/bin/open")
        .arg(url.as_str())
        .spawn();
}

fn page(app: &AppHandle) -> std::sync::MutexGuard<'_, Page> {
    app.state::<Shell>().inner().page.lock().unwrap()
}

pub fn now(app: &AppHandle) -> Now {
    match &*page(app) {
        Page::Starting => Now::Starting,
        Page::Ready(url) => Now::Ready(url.clone()),
        Page::Failed(_) => Now::Failed,
        Page::Updating => Now::Updating,
    }
}

/// For the bundled page: which state it is in, and why the server did not start.
pub fn described(app: &AppHandle) -> (&'static str, Option<serde_json::Value>) {
    match &*page(app) {
        Page::Starting => ("starting", None),
        Page::Ready(_) => ("ready", None),
        Page::Updating => ("updating", None),
        Page::Failed(Failed { code, message }) => {
            ("failed", Some(serde_json::json!({ "code": code, "text": message })))
        }
    }
}

/// False when a server is starting or running already.
pub fn starting(app: &AppHandle) -> bool {
    let mut page = page(app);
    if matches!(*page, Page::Starting | Page::Ready(_)) {
        return false;
    }
    *page = Page::Starting;
    true
}

/// False when nobody waits for this server any more.
pub fn ready(app: &AppHandle, url: Url) -> bool {
    let shown = arrive(app, url);
    if shown {
        show(app);
    }
    shown
}

/// `ready`, without bringing the window to the front or opening it.
pub fn arrive(app: &AppHandle, url: Url) -> bool {
    {
        let mut page = page(app);
        if !matches!(*page, Page::Starting) {
            return false;
        }
        *page = Page::Ready(url.clone());
    }
    go(app, url);
    true
}

/// The dev server is away and the window has no page of it to keep. The bundled page stands in,
/// in the same window, until the server is back.
pub fn lose(app: &AppHandle, failed: Failed) {
    *page(app) = Page::Failed(failed);
    go(app, bundled());
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Life {
    /// Something can be read. Also a page that is too busy to answer: it is never disturbed.
    Shown,
    /// The page started, and then shows nothing.
    Blank,
    /// The page's own scripts never ran, so nothing in it can load it again.
    Never,
}

/// `__root.tsx` sets the attribute once, when the page is there. Vite's error screen loads
/// the page again itself.
const LIFE: &str = "(() => {
  const has = (what) => !!document.querySelector(what)
  if (has('vite-error-overlay')) return 'shown'
  if (!has('html[data-app-mounted]')) return 'never'
  return has('body :is(h1, h2, p, a, button)') ? 'shown' : 'blank'
})()";

/// What the page in the window says about itself. `None` when no window is open.
pub async fn life(app: &AppHandle) -> Option<Life> {
    let window = app.get_webview_window("main")?;
    let (tell, mut told) = tauri::async_runtime::channel(1);
    let asked = window.eval_with_callback(LIFE, move |answer| drop(tell.try_send(answer)));
    let answer = match asked {
        Ok(()) => tokio::time::timeout(Duration::from_secs(2), told.recv()).await,
        Err(_) => return Some(Life::Shown),
    };
    Some(match answer {
        Ok(Some(answer)) if answer.contains("never") || answer.is_empty() => Life::Never,
        Ok(Some(answer)) if answer.contains("blank") => Life::Blank,
        _ => Life::Shown,
    })
}

/// Where in the app the window is, if it is there.
pub fn place(app: &AppHandle) -> Option<Url> {
    let Now::Ready(server) = now(app) else {
        return None;
    };
    let own: Vec<Url> = [server].into_iter().chain(live(app)).collect();
    let at = app.get_webview_window("main")?.url().ok()?;
    own.iter().any(|own| own.origin() == at.origin()).then_some(at)
}

/// Loads the page again, in the same window and at the same place in the app.
pub fn reload(app: &AppHandle) {
    let (Some(window), Now::Ready(server)) = (app.get_webview_window("main"), now(app)) else {
        return;
    };
    let mut to = place(app).unwrap_or_else(|| shown(app, server));
    // With one, WebKit only scrolls.
    to.set_fragment(None);
    update::page_left(app);
    let _ = window.navigate(to);
}

pub fn fail(app: &AppHandle, failed: Failed) {
    eprintln!("{}", failed.message);
    *page(app) = Page::Failed(failed);
    go(app, bundled());
    show(app);
}

/// Moves the window to the bundled page, which goes on without the server. Gives
/// the port the server had.
pub fn updating(app: &AppHandle) -> Option<u16> {
    let before = std::mem::replace(&mut *page(app), Page::Updating);
    go(app, bundled());
    match before {
        Page::Ready(url) => url.port(),
        _ => None,
    }
}

fn live(app: &AppHandle) -> Option<Url> {
    app.state::<Shell>().inner().live.lock().unwrap().clone()
}

pub fn is_live(app: &AppHandle) -> bool {
    live(app).is_some()
}

fn title(app: &AppHandle) -> String {
    let name = &app.package_info().name;
    if let Some(port) = settings::test_copy(app) {
        format!("Test copy, port {port} (not your data)")
    } else if is_live(app) {
        format!("{name} (live pages)")
    } else {
        name.clone()
    }
}

/// `to` on the server whose pages the window shows now.
fn shown(app: &AppHandle, mut to: Url) -> Url {
    if let Some(live) = live(app) {
        let _ = to.set_port(live.port());
    }
    to
}

/// Whether there is anything to do for `show_live`. `at` is the page in the window, if one is open.
/// A window that is still being made opens at the pages of before, so it is not changed over yet,
/// and one that shows other pages than was recorded is changed over again.
fn changes_over(before: Option<&Url>, to: Option<&Url>, open: bool, at: Option<&Url>) -> bool {
    match to {
        None => before.is_some(),
        Some(_) if !open => false,
        Some(to) => before != Some(to) || at.is_some_and(|at| at.origin() != to.origin()),
    }
}

/// Changes over to the live pages, or with `None` back to the built-in ones, at the same
/// place in the app. It waits while the page has unsaved changes.
pub fn show_live(app: &AppHandle, to: Option<Url>) {
    let before = live(app);
    let window = app.get_webview_window("main");
    let at = window.as_ref().and_then(|window| window.url().ok());
    let at = at.filter(|at| at.scheme() == "http");
    if !changes_over(before.as_ref(), to.as_ref(), window.is_some(), at.as_ref())
        || (matches!(now(app), Now::Ready(_)) && update::unsaved(app))
    {
        return;
    }
    *app.state::<Shell>().inner().live.lock().unwrap() = to;
    let (Some(window), Now::Ready(server)) = (window, now(app)) else {
        return;
    };
    let _ = window.set_title(&title(app));
    // Kept if the window is somewhere in the app, on either server.
    let own: Vec<Url> = before.into_iter().chain([server.clone()]).collect();
    let at = at.filter(|at| route(at, &own) == Route::Load);
    let mut at = at.unwrap_or_else(|| server.clone());
    let _ = at.set_port(server.port());
    go(app, shown(app, at));
}

/// The page inside the app, which needs no server. See `apps/app/src/recovery`.
fn bundled() -> Url {
    "tauri://localhost/index.html".parse().expect("an address")
}

/// Changes the page of the window, if it is open.
fn go(app: &AppHandle, to: Url) {
    if let Some(window) = app.get_webview_window("main") {
        if window.url().is_ok_and(|at| at != to) {
            update::page_left(app);
            let _ = window.navigate(to);
        }
    }
}

/// Whether closing the window quits the app: only when nothing is worth keeping open.
/// The dev app goes on waiting for its server.
pub fn closing_quits(app: &AppHandle) -> bool {
    matches!(now(app), Now::Failed) && !update::installing(app) && !settings::is_dev(app)
}

/// `JOB_APPLIER_TEST_WINDOW=x,y` opens the window there without taking the focus,
/// so that a signed release can be checked while someone is using the Mac.
pub fn test_position() -> Option<(f64, f64)> {
    let place = std::env::var("JOB_APPLIER_TEST_WINDOW").ok()?;
    let (x, y) = place.split_once(',')?;
    Some((x.parse().ok()?, y.parse().ok()?))
}

/// Debug builds only: `JOB_APPLIER_TEST_WINDOW=hidden` runs the app with a window that is never
/// shown. `drive.rs` says what is in it.
pub fn hidden() -> bool {
    cfg!(debug_assertions) && std::env::var("JOB_APPLIER_TEST_WINDOW").is_ok_and(|at| at == "hidden")
}

/// A hidden page is told that it is visible, because Vite waits with everything until then.
const VISIBLE: &str =
    "Object.defineProperty(Document.prototype, 'visibilityState', { get: () => 'visible' })";

/// Puts the window where it was when it was last open, and lets macOS keep that up to date from
/// here on. It moves the window to a display that is there if its own is gone.
#[cfg(target_os = "macos")]
fn remember(window: &tauri::WebviewWindow) {
    use objc2_foundation::NSString;
    let of = window.clone();
    let _ = window.run_on_main_thread(move || {
        let Ok(window) = of.ns_window() else { return };
        // SAFETY: Tauri gives its own open NSWindow, and this is the main thread.
        let window = unsafe { &*window.cast::<objc2_app_kit::NSWindow>() };
        let name = NSString::from_str("main");
        window.setFrameUsingName(&name);
        window.setFrameAutosaveName(&name);
    });
}

/// Brings the window to the front, opening it first if it was closed.
pub fn show(app: &AppHandle) {
    if crate::no_window() {
        return;
    }
    if let Some(window) = app.get_webview_window("main") {
        if hidden() {
            return;
        }
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
        return;
    }
    let url = match now(app) {
        Now::Starting => return,
        Now::Ready(url) => WebviewUrl::External(shown(app, url)),
        Now::Failed | Now::Updating => WebviewUrl::App("index.html".into()),
    };
    let downloads = app.path().download_dir().ok();
    let mut builder = WebviewWindowBuilder::new(app, "main", url)
        .title(title(app))
        .inner_size(1200.0, 800.0)
        .initialization_script(LINKS)
        .on_navigation({
            let app = app.clone();
            move |url| {
                let own: Vec<Url> = match now(&app) {
                    Now::Ready(server) => [server].into_iter().chain(live(&app)).collect(),
                    _ => Vec::new(),
                };
                match route(url, &own) {
                    Route::Load => true,
                    Route::Browser => {
                        browse(url);
                        false
                    }
                    Route::Block => false,
                }
            }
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
    if hidden() {
        builder = builder
            .visible(false)
            .focused(false)
            .initialization_script(VISIBLE)
            .background_throttling(BackgroundThrottlingPolicy::Disabled);
    }
    match builder.build() {
        Ok(window) => {
            // Again once it is on that screen: macOS first keeps a strip of it on the main one.
            if let Some((x, y)) = place {
                let _ = window.set_position(tauri::LogicalPosition::new(x, y));
            }
            #[cfg(target_os = "macos")]
            if settings::is_dev(app) && place.is_none() {
                remember(&window);
            }
            let app = app.clone();
            window.on_window_event(move |event| {
                if matches!(event, tauri::WindowEvent::Destroyed) {
                    update::page_left(&app);
                }
            });
        }
        Err(error) => {
            eprintln!("could not open the window: {error}");
            app.exit(1);
        }
    }
}

/// Brings the window to the front at one of the server's own pages, such as the
/// item a notification was about.
pub fn open(app: &AppHandle, to: Url) {
    show(app);
    if let Now::Ready(server) = now(app) {
        if route(&to, &[server]) == Route::Load {
            go(app, shown(app, to));
        }
    }
}

/// Shows the update screen without the server's pages, so a release whose pages are
/// broken can still be replaced. Without a server the main window shows it already.
pub fn updates(app: &AppHandle) {
    if !matches!(now(app), Now::Ready(_)) || crate::no_window() {
        return show(app);
    }
    if let Some(window) = app.get_webview_window("updates") {
        let _ = window.show();
        let _ = window.set_focus();
        return;
    }
    let built = WebviewWindowBuilder::new(app, "updates", WebviewUrl::App("index.html".into()))
        .title(&app.package_info().name)
        .inner_size(640.0, 480.0)
        .on_navigation(|url| match route(url, &[]) {
            Route::Load => true,
            Route::Browser => {
                browse(url);
                false
            }
            Route::Block => false,
        })
        .build();
    if let Err(error) = built {
        eprintln!("could not open the update window: {error}");
    }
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
        let own: Vec<Url> = server.iter().map(|server| server.parse().unwrap()).collect();
        route(&url.parse().unwrap(), &own)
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
    fn live_pages_add_one_origin_and_no_other() {
        let own = ["http://127.0.0.1:7304/app", "http://127.0.0.1:7305/app"];
        let own = own.map(|own| own.parse().unwrap());
        for (url, expected) in [
            ("http://127.0.0.1:7305/app/stats", Route::Load),
            ("http://127.0.0.1:7304/app", Route::Load),
            ("http://127.0.0.1:7204/app", Route::Browser),
            ("http://127.0.0.1:7205/", Route::Browser),
        ] {
            assert_eq!(route(&url.parse().unwrap(), &own), expected, "{url}");
        }
    }

    #[test]
    fn live_pages_are_only_shown_in_a_window_that_is_there() {
        let page = |port| -> Url { format!("http://127.0.0.1:{port}/app").parse().unwrap() };
        let (own, live) = (page(7304), page(7305));
        // The window is still being made, at its own pages.
        assert!(!changes_over(None, Some(&live), false, None));
        assert!(changes_over(None, Some(&live), true, Some(&own)));
        // It was recorded, and the window came up with its own pages after all.
        assert!(changes_over(Some(&live), Some(&live), true, Some(&own)));
        assert!(!changes_over(Some(&live), Some(&live), true, Some(&live)));
        assert!(changes_over(Some(&live), None, false, None));
        assert!(!changes_over(None, None, true, Some(&own)));
    }

    #[test]
    fn without_a_server_only_the_bundled_page_loads() {
        assert_eq!(routed("tauri://localhost/index.html", None), Route::Load);
        assert_eq!(routed("http://127.0.0.1:4567/", None), Route::Browser);
    }
}
