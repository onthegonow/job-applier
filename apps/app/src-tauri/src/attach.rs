//! Job Applier Dev shows a dev server that someone else runs (`bun run dev:live`). It
//! only ever asks that server for its pages: it starts and stops none, and it opens no
//! data folder.

use std::net::{Ipv4Addr, SocketAddr, TcpStream};
use std::time::{Duration, Instant};

use tauri::{AppHandle, Url};

use crate::window::{self, Failed, Now};
use crate::{host, settings};

const EVERY: Duration = Duration::from_secs(1);
/// How long the window waits for the server before it says that there is none.
const PATIENCE: Duration = Duration::from_secs(3);

pub fn watch(app: AppHandle) {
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
    let page: Url = format!("http://127.0.0.1:{port}/app").parse().expect("an address");
    let away = Failed::new(
        "DEV_SERVER_AWAY",
        format!("The dev app is not running at http://127.0.0.1:{port}. Start it with `bun run dev:live`, and it opens here by itself."),
    );
    let mut waiting: Option<Instant> = None;
    loop {
        match window::now(app) {
            // Vite's own script reloads the page after a restart. A server that only
            // restarts its API never stops listening here.
            Now::Ready(_) if !listens(port) => window::lose(app, away.clone()),
            Now::Ready(_) | Now::Updating => waiting = None,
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

fn listens(port: u16) -> bool {
    let at = SocketAddr::from((Ipv4Addr::LOCALHOST, port));
    TcpStream::connect_timeout(&at, Duration::from_secs(1)).is_ok()
}
