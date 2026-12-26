//! Runs the bundled server for as long as the app runs.

use std::collections::HashMap;
use std::io::Write;
use std::net::TcpListener;
use std::path::Path;
use std::time::{Duration, Instant};

use tauri::{AppHandle, Manager};
use tauri_plugin_shell::process::{Command, CommandEvent};

use crate::window::{self, Page, Shell};
use crate::settings;

/// Printed by the server once it is listening and its startup has finished.
const READY: &str = "pikku: ready on http://";
const READY_TIMEOUT: Duration = Duration::from_secs(60);
const STOP_WAIT: Duration = Duration::from_secs(3);
/// The server's exit code when another server holds the data folder (`config.ts`).
const DATA_FOLDER_IN_USE: i32 = 75;

pub fn start(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        if let Err(message) = run(&app).await {
            window::fail(&app, message);
        }
    });
}

/// Asks the server to finish and close its database, and forces it if it has not
/// after `STOP_WAIT`. If this app dies without doing so, the server notices on
/// its own (`PIKKU_PARENT_PID`).
pub fn stop(app: &AppHandle) {
    let child = app.state::<Shell>().child.lock().unwrap().take();
    if let Some(child) = child {
        end(child.pid(), STOP_WAIT, || {
            let _ = child.kill();
        });
    }
}

fn end(pid: u32, wait: Duration, force: impl FnOnce()) {
    signal(pid, "-TERM");
    let asked = Instant::now();
    while signal(pid, "-0") {
        if asked.elapsed() >= wait {
            return force();
        }
        std::thread::sleep(Duration::from_millis(50));
    }
}

/// Whether the process was there to receive `signal`.
fn signal(pid: u32, signal: &str) -> bool {
    std::process::Command::new("/bin/kill")
        .args([signal, &pid.to_string()])
        .stderr(std::process::Stdio::null())
        .status()
        .is_ok_and(|status| status.success())
}

async fn run(app: &AppHandle) -> Result<(), String> {
    let env: HashMap<String, String> = std::env::vars_os()
        .filter_map(|(key, value)| Some((key.into_string().ok()?, value.into_string().ok()?)))
        .collect();
    let paths = app.path();
    // `Data` has a folder of its own: its parent also holds `launch.json` and
    // whatever else the person keeps there, which the app never touches.
    let support = paths.data_dir().map_err(text)?.join("Job Applier");
    let settings =
        settings::resolve(&env, &support.join("launch.json"), &support.join("Data"))?;
    settings::prepare(&settings.data_dir)?;

    let port = match settings.port {
        Some(port) => port,
        None => free_port().map_err(text)?,
    };
    let folder = |path: &Path| path.to_string_lossy().into_owned();
    let mut vars = settings::secrets(&settings.data_dir, &env)?;
    let mut set = |name: &str, value: String| vars.push((name.into(), value));
    set("HOST", "127.0.0.1".into());
    set("PORT", port.to_string());
    set("FRONTEND_URL", format!("http://127.0.0.1:{port}"));
    set("PIKKU_DATA_DIR", folder(&settings.data_dir));
    set("JOB_APPLIER_ROOT", folder(&settings.root));
    set("PIKKU_PARENT_PID", std::process::id().to_string());
    set(
        "PIKKU_MIGRATIONS_DIR",
        folder(&paths.resource_dir().map_err(text)?.join("db/sqlite")),
    );
    set("PIKKU_DATABASE_FILE", folder(&settings.database_file));
    if let Some(preview) = settings.preview {
        set("JOB_APPLIER_PREVIEW", preview);
    }

    let log_file = settings.data_dir.join("server.log");
    let mut log = std::fs::File::create(&log_file).map_err(text)?;
    let see_log = format!("Details are in {}.", log_file.display());
    let command = || -> Result<Command, String> {
        Ok(crate::sidecar(app)
            .map_err(text)?
            .envs(vars.clone())
            .current_dir(&settings.data_dir))
    };

    // The server does not migrate by itself, and must not serve before this.
    let migrated = command()?
        .args(["db", "migrate"])
        .output()
        .await
        .map_err(text)?;
    let _ = log.write_all(&migrated.stdout);
    let _ = log.write_all(&migrated.stderr);
    let in_use = format!(
        "Another Job Applier server is already using the data folder {}. Quit it, then open Job Applier again.",
        settings.data_dir.display()
    );
    if migrated.status.code() == Some(DATA_FOLDER_IN_USE) {
        return Err(in_use);
    }
    if !migrated.status.success() {
        return Err(format!(
            "Job Applier could not prepare its database, so it did not start. {see_log}"
        ));
    }

    let (mut events, child) = command()?.spawn().map_err(text)?;
    *app.state::<Shell>().child.lock().unwrap() = Some(child);

    let slow = app.clone();
    let slow_message = format!("Job Applier did not finish starting. {see_log}");
    std::thread::spawn(move || {
        std::thread::sleep(READY_TIMEOUT);
        if matches!(*slow.state::<Shell>().page.lock().unwrap(), Page::Starting) {
            stop(&slow);
            window::fail(&slow, slow_message);
        }
    });

    while let Some(event) = events.recv().await {
        match event {
            CommandEvent::Stdout(bytes) | CommandEvent::Stderr(bytes) => {
                let _ = log.write_all(&bytes);
                let _ = log.write_all(b"\n");
                if String::from_utf8_lossy(&bytes).contains(READY) {
                    let url = format!("http://127.0.0.1:{port}/app");
                    window::ready(app, url.parse().map_err(|_| "Bad address".to_string())?);
                }
            }
            CommandEvent::Terminated(ended) => {
                // Gone already, so there is nothing left to signal. An empty slot
                // means `stop` ended it, and whoever called that reports why.
                if app.state::<Shell>().child.lock().unwrap().take().is_none() {
                    return Ok(());
                }
                if ended.code == Some(DATA_FOLDER_IN_USE) {
                    return Err(in_use);
                }
                return Err(format!(
                    "The Job Applier server stopped. Quit Job Applier and open it again. {see_log}"
                ));
            }
            _ => {}
        }
    }
    Ok(())
}

fn free_port() -> std::io::Result<u16> {
    loop {
        let port = TcpListener::bind(("127.0.0.1", 0))?.local_addr()?.port();
        if port != 7104 {
            return Ok(port);
        }
    }
}

fn text(error: impl std::fmt::Display) -> String {
    error.to_string()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{BufRead, BufReader};
    use std::process::{Command, Stdio};

    /// Runs `script`, which prints once it is ready, and ends it. Returns how
    /// long that took and whether it had to be forced.
    fn ending(script: &str) -> (Duration, bool) {
        let mut child = Command::new("/bin/sh")
            .args(["-c", script])
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        let pid = child.id();
        BufReader::new(child.stdout.take().unwrap())
            .read_line(&mut String::new())
            .unwrap();
        // Reaped as the shell plugin does it, from another thread.
        let reaper = std::thread::spawn(move || child.wait());
        let started = Instant::now();
        let mut forced = false;
        end(pid, Duration::from_millis(600), || {
            forced = true;
            signal(pid, "-KILL");
        });
        let took = started.elapsed();
        assert!(!signal(pid, "-0") || !forced);
        reaper.join().unwrap().unwrap();
        (took, forced)
    }

    #[test]
    fn a_server_that_stops_when_asked_is_waited_for_and_not_forced() {
        let (took, forced) =
            ending("trap 'sleep 0.2; exit' TERM; echo; while :; do sleep 0.05; done");
        assert!(!forced);
        assert!(took >= Duration::from_millis(200), "{took:?}");
    }

    #[test]
    fn a_server_that_ignores_the_request_is_forced_after_the_wait() {
        let (took, forced) = ending("trap '' TERM; echo; exec sleep 5");
        assert!(forced);
        assert!(took >= Duration::from_millis(600) && took < Duration::from_secs(3), "{took:?}");
    }
}
