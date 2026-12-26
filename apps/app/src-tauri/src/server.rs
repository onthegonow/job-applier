//! Runs the bundled server for as long as the app runs.

use std::collections::HashMap;
use std::io::Write;
use std::net::TcpListener;
use std::path::Path;
use std::time::Duration;

use tauri::{AppHandle, Manager};
use tauri_plugin_shell::process::{Command, CommandEvent};

use crate::window::{self, Page, Shell};
use crate::settings;

/// Printed by the server once it is listening and its startup has finished.
const READY: &str = "pikku: ready on http://";
const READY_TIMEOUT: Duration = Duration::from_secs(60);

pub fn start(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        if let Err(message) = run(&app).await {
            window::fail(&app, message);
        }
    });
}

/// Asks the server to finish and close its database. If this app dies without
/// doing so, the server notices on its own (`PIKKU_PARENT_PID`).
pub fn stop(app: &AppHandle) {
    let child = app.state::<Shell>().child.lock().unwrap().take();
    if let Some(child) = child {
        let _ = std::process::Command::new("/bin/kill")
            .args(["-TERM", &child.pid().to_string()])
            .status();
    }
}

async fn run(app: &AppHandle) -> Result<(), String> {
    let env: HashMap<String, String> = std::env::vars_os()
        .filter_map(|(key, value)| Some((key.into_string().ok()?, value.into_string().ok()?)))
        .collect();
    let paths = app.path();
    let default_dir = paths.app_data_dir().map_err(text)?;
    let launch_file = paths
        .data_dir()
        .map_err(text)?
        .join("Job Applier/launch.json");
    let settings = settings::resolve(&env, &launch_file, &default_dir)?;
    if settings.data_dir == default_dir {
        std::fs::create_dir_all(&default_dir).map_err(text)?;
    }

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
    if let Some(file) = &settings.database_file {
        set("PIKKU_DATABASE_FILE", folder(file));
    }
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
            CommandEvent::Terminated(_) => {
                // Gone already, so there is nothing left to signal.
                app.state::<Shell>().child.lock().unwrap().take();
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
