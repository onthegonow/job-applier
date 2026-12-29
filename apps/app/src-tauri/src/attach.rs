//! Job Applier Dev shows a dev server that someone else runs (`bun run dev:live`). It
//! only ever asks that server for its pages: it starts and stops none, and it opens no
//! data folder. The release candidate shows the newest pages in the same way, from the
//! second page server of `dev:live`, and keeps its own server and data.

use std::net::{Ipv4Addr, SocketAddr, TcpStream};
use std::time::{Duration, Instant};

use tauri::{AppHandle, Url};

use crate::window::{self, Failed, Life, Now};
use crate::{host, settings, update};

const EVERY: Duration = Duration::from_secs(1);
/// How long the window waits for the server before it says that there is none.
const PATIENCE: Duration = Duration::from_secs(3);

/// How often in a row the live pages may be missing before the built-in ones return.
const MISSES: u32 = 5;

/// How many seconds a page may show nothing before it is loaded again. Each further try waits
/// twice as long, up to 8 times. The first load after a start of Vite takes about 7 seconds.
const SILENT: u32 = 8;

/// Notices a page that never came up. One loads its scripts while the server restarts and gets
/// none of them, and then nothing in the page can load it again.
#[derive(Default)]
struct Pulse {
    silent: u32,
    tries: u32,
}

impl Pulse {
    /// Whether to load the page again, asked once a second.
    fn lost(&mut self, shown: bool) -> bool {
        if shown {
            *self = Pulse::default();
            return false;
        }
        self.silent += 1;
        self.silent >= SILENT << self.tries.min(3)
    }

    async fn check(&mut self, app: &AppHandle, page: &Url) {
        // The second look is for a page that came up while the server was asked.
        if self.lost(shows(app).await) && host::answers(page).await && !shows(app).await {
            eprintln!("The page did not come up, so it is loaded again.");
            window::reload(app);
            self.silent = 0;
            self.tries += 1;
        }
    }
}

/// Whether the window has a page to keep. A closed window has none to load again.
async fn shows(app: &AppHandle) -> bool {
    match window::life(app).await {
        None | Some(Life::Shown) => true,
        Some(Life::Blank) => update::unsaved(app),
        Some(Life::Never) => {
            // What an earlier page said about unsaved changes went with it.
            update::page_left(app);
            false
        }
    }
}

pub fn watch(app: AppHandle) {
    if settings::is_candidate(&app) {
        tauri::async_runtime::spawn(async move { live_pages(&app).await });
        return;
    }
    if !settings::is_dev(&app) {
        return;
    }
    tauri::async_runtime::spawn(async move {
        match settings::dev_port(&settings::environment()) {
            Ok(port) => follow(&app, port).await,
            Err(message) => window::fail(&app, Failed::new("SETTINGS", message)),
        }
    });
}

/// Shows the server's page when it answers, each time it comes back.
async fn follow(app: &AppHandle, port: u16) {
    let mut page = app_page(port);
    let away = Failed::new(
        "DEV_SERVER_AWAY",
        format!("The dev app is not running at http://127.0.0.1:{port}. Start it with `bun run dev:live`, and it opens here by itself."),
    );
    let mut waiting: Option<Instant> = None;
    let mut pulse = Pulse::default();
    loop {
        match window::now(app) {
            // A page that is up stays, and Vite's own script in it reloads it after a restart.
            Now::Ready(_) if !listens(port) => {
                let open = window::life(app).await.is_some();
                if !open || pulse.lost(shows(app).await) {
                    pulse = Pulse::default();
                    window::lose(app, away.clone());
                }
            }
            Now::Ready(_) => {
                waiting = None;
                page = window::place(app).unwrap_or(page);
                pulse.check(app, &page).await;
            }
            Now::Updating => waiting = None,
            Now::Starting => {
                let since = *waiting.get_or_insert_with(Instant::now);
                if host::answers(&page).await {
                    window::ready(app, page.clone());
                } else if since.elapsed() >= PATIENCE {
                    waiting = None;
                    window::fail(app, away.clone());
                }
            }
            // It comes back many times a day, so it takes no focus and opens no window.
            Now::Failed => {
                if host::answers(&page).await && window::starting(app) {
                    window::arrive(app, page.clone());
                }
            }
        }
        tokio::time::sleep(EVERY).await;
    }
}

/// Moves the candidate's window to the live pages while they are served, and back.
async fn live_pages(app: &AppHandle) {
    let mut missed = 0;
    let mut pulse = Pulse::default();
    loop {
        let port = match window::now(app) {
            Now::Ready(server) => server.port().and_then(|own| settings::live_pages_port(app, own)),
            _ => None,
        };
        match port {
            None => window::show_live(app, None),
            Some(port) if window::is_live(app) => {
                missed = if listens(port) { 0 } else { missed + 1 };
                if missed == 0 {
                    // Does nothing while the window is there.
                    window::show_live(app, Some(app_page(port)));
                    pulse.check(app, &app_page(port)).await;
                } else if missed >= MISSES {
                    // Clears what a page that is gone said about unsaved changes.
                    shows(app).await;
                    window::show_live(app, None);
                }
            }
            Some(port) => {
                missed = 0;
                let page = app_page(port);
                if host::answers(&page).await {
                    window::show_live(app, Some(page));
                }
            }
        }
        tokio::time::sleep(EVERY).await;
    }
}

fn app_page(port: u16) -> Url {
    format!("http://127.0.0.1:{port}/app").parse().expect("an address")
}

fn listens(port: u16) -> bool {
    let at = SocketAddr::from((Ipv4Addr::LOCALHOST, port));
    TcpStream::connect_timeout(&at, Duration::from_secs(1)).is_ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_page_that_stays_silent_is_loaded_again_with_longer_waits() {
        let mut pulse = Pulse::default();
        let mut waits = vec![];
        for _ in 0..5 {
            let mut seconds = 1;
            while !pulse.lost(false) {
                seconds += 1;
            }
            waits.push(seconds);
            (pulse.silent, pulse.tries) = (0, pulse.tries + 1);
        }
        assert_eq!(waits, [8, 16, 32, 64, 64]);
        assert!(!pulse.lost(true));
        assert_eq!((pulse.silent, pulse.tries), (0, 0));
    }
}
