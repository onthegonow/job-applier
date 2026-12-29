//! What an update needs from whatever runs the server. Today the window owns the
//! server as its child. A background service can take over by implementing `Host`
//! again; the order of an update in `update.rs` does not change.

use std::future::Future;
use std::net::TcpListener;
use std::time::Duration;

use serde_json::{json, Value};
use tauri::{AppHandle, Url};

use crate::{server, settings};
use crate::update::Problem;
use crate::window::{self, Now};

/// How long a released port may take to be free.
const PORT_WAIT: Duration = Duration::from_secs(10);

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Work {
    /// Nothing runs, so there is nothing to wait for.
    NoServer,
    /// New work is held back and this many steps are still running.
    Running(u32),
}

pub trait Host: Send + Sync {
    /// Holds new work back and says how much still runs. Repeating it renews the
    /// hold. An error means nobody knows, so it is not safe to go on.
    fn hold(&self) -> impl Future<Output = Result<Work, ()>> + Send;
    /// Lets work start again.
    fn release(&self) -> impl Future<Output = ()> + Send;
    /// Ends the server without ever forcing it, and waits for its port.
    fn stop(&self) -> impl Future<Output = Result<(), Problem>> + Send;
    /// Starts the server again after an update that did not happen.
    fn start(&self);
}

/// The server is this app's own child process.
pub struct WindowOwned(pub AppHandle);

impl Host for WindowOwned {
    async fn hold(&self) -> Result<Work, ()> {
        let server = match window::now(&self.0) {
            Now::Failed => return Ok(Work::NoServer),
            Now::Ready(url) => url,
            Now::Starting | Now::Updating => return Err(()),
        };
        let answer = post(&self.0, &server, "/editor/updates/prepare", json!({})).await?;
        match (answer["held"].as_bool(), answer["working"].as_u64()) {
            (Some(true), Some(working)) => {
                Ok(Work::Running(working.try_into().unwrap_or(u32::MAX)))
            }
            _ => Err(()),
        }
    }

    async fn release(&self) {
        if let Now::Ready(server) = window::now(&self.0) {
            let _ = post(&self.0, &server, "/editor/updates/finish", json!({})).await;
        }
    }

    async fn stop(&self) -> Result<(), Problem> {
        let port = window::updating(&self.0);
        if !server::finish(&self.0).await {
            return Err(Problem::Stop);
        }
        match port {
            Some(port) if !freed(port, PORT_WAIT).await => Err(Problem::Port),
            _ => Ok(()),
        }
    }

    fn start(&self) {
        server::again(&self.0);
    }
}

async fn freed(port: u16, wait: Duration) -> bool {
    let asked = std::time::Instant::now();
    while TcpListener::bind(("127.0.0.1", port)).is_err() {
        if asked.elapsed() >= wait {
            return false;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    true
}

/// Calls the app's own server, which only answers its own origin.
pub async fn post(app: &AppHandle, server: &Url, path: &str, body: Value) -> Result<Value, ()> {
    let origin = server.origin().ascii_serialization();
    let base = settings::api_base(app);
    let send = async {
        crate::update::tls();
        reqwest::Client::builder()
            .no_proxy()
            .timeout(Duration::from_secs(10))
            .build()?
            .post(format!("{origin}{base}{path}"))
            .header("Origin", &origin)
            .json(&body)
            .send()
            .await?
            .error_for_status()?
            .json()
            .await
    };
    let answer: Result<Value, reqwest::Error> = send.await;
    answer.map_err(|error| eprintln!("{path} did not answer: {error}"))
}

/// Whether the dev server gives both its page and an answer from its API, which start apart.
pub async fn answers(page: &Url) -> bool {
    crate::update::tls();
    // The first page after a start can take Vite a while.
    let client = reqwest::Client::builder().no_proxy().timeout(Duration::from_secs(30)).build();
    let (Ok(client), Ok(api)) = (client, page.join("/api/auth/ok")) else {
        return false;
    };
    for url in [page.clone(), api] {
        let answer = client.get(url).send().await;
        if !answer.is_ok_and(|answer| answer.status().is_success()) {
            return false;
        }
    }
    true
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_port_held_by_another_program_is_waited_for_and_then_reported() {
        tauri::async_runtime::block_on(async {
            let held = TcpListener::bind(("127.0.0.1", 0)).unwrap();
            let port = held.local_addr().unwrap().port();
            assert!(!freed(port, Duration::from_millis(200)).await);
            let release = tauri::async_runtime::spawn(async move {
                tokio::time::sleep(Duration::from_millis(200)).await;
                drop(held);
            });
            assert!(freed(port, Duration::from_secs(5)).await);
            release.await.unwrap();
        });
    }
}
