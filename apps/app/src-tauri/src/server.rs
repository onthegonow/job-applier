//! Runs the bundled server for as long as the app runs.

use std::io::Write;
use std::net::TcpListener;
use std::path::Path;
use std::time::{Duration, Instant};

use tauri::{AppHandle, Manager};
use tauri_plugin_shell::process::{Command, CommandChild, CommandEvent};

use crate::prepare::{self, Failure, DATA_FOLDER_IN_USE};
use crate::window::{self, Failed, Shell};
use crate::{settings, update};

/// Printed by the server once it is listening and its startup has finished.
const READY: &str = "pikku: ready on http://";
const READY_TIMEOUT: Duration = Duration::from_secs(60);
/// When the app quits.
const STOP_WAIT: Duration = Duration::from_secs(3);
/// When an update needs the server gone. It is never forced, so this can be long.
const FINISH_WAIT: Duration = Duration::from_secs(30);

/// What to do when the server ends by itself or because it was asked to.
#[derive(Default, PartialEq)]
enum After {
    #[default]
    Report,
    Nothing,
    StartAgain,
}

/// The running server. Whoever takes `child` out is the one that acts on its end.
#[derive(Default)]
pub struct Slot {
    child: Option<CommandChild>,
    after: After,
    /// Counts the starts, so a late timer knows its own.
    start: u32,
}

pub fn start(app: AppHandle) {
    // Its server is someone else's. See `attach.rs`.
    if settings::is_dev(&app) {
        return;
    }
    tauri::async_runtime::spawn(async move {
        if let Err(failed) = run(&app).await {
            window::fail(&app, failed);
        }
    });
}

/// Starts the server once more, unless one is starting, running or still ending.
pub fn again(app: &AppHandle) {
    let ended = slot(app).child.is_none();
    if ended && window::starting(app) {
        start(app.clone());
    }
}

fn slot(app: &AppHandle) -> std::sync::MutexGuard<'_, Slot> {
    app.state::<Shell>().inner().server.lock().unwrap()
}

/// Asks the server to finish and close its database, and forces it if it has not
/// after `STOP_WAIT`. If this app dies without doing so, the server notices on
/// its own (`PIKKU_PARENT_PID`).
pub fn stop(app: &AppHandle) {
    let child = slot(app).child.take();
    if let Some(child) = child {
        end(child.pid(), STOP_WAIT, || {
            let _ = child.kill();
        });
    }
}

/// Asks the server to finish and waits for it, without forcing it. False when it
/// did not end in time: it still will, and is then started again.
pub async fn finish(app: &AppHandle) -> bool {
    let pid = {
        let mut slot = slot(app);
        let Some(pid) = slot.child.as_ref().map(CommandChild::pid) else {
            return true;
        };
        slot.after = After::Nothing;
        pid
    };
    signal(pid, "-TERM");
    let asked = Instant::now();
    loop {
        tokio::time::sleep(Duration::from_millis(100)).await;
        // Checked and changed under one lock, so the end is seen here or acted on there.
        let mut slot = slot(app);
        if slot.child.is_none() {
            return true;
        }
        if asked.elapsed() >= FINISH_WAIT {
            slot.after = After::StartAgain;
            return false;
        }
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

async fn run(app: &AppHandle) -> Result<(), Failed> {
    let env = settings::environment();
    let paths = app.path();
    let settings = settings::of(app).map_err(|message| Failed::new("SETTINGS", message))?;
    let candidate = settings::is_candidate(app);
    let log_name = settings::log_name(candidate);
    settings::prepare(&settings.data_dir, log_name)
        .map_err(|message| Failed::new("DATA_FOLDER", message))?;

    let port = match settings.port {
        Some(port) => port,
        None => free_port(candidate.then_some(settings::CANDIDATE_PORT)).map_err(text)?,
    };
    let folder = |path: &Path| path.to_string_lossy().into_owned();
    let mut vars = settings::secrets(&settings.data_dir, &env)
        .map_err(|message| Failed::new("SECRETS", message))?;
    let mut set = |name: &str, value: String| vars.push((name.into(), value));
    set("HOST", "127.0.0.1".into());
    set("PORT", port.to_string());
    set("FRONTEND_URL", format!("http://127.0.0.1:{port}"));
    set("PIKKU_DATA_DIR", folder(&settings.data_dir));
    set("JOB_APPLIER_ROOT", folder(&settings.root));
    set("PIKKU_PARENT_PID", std::process::id().to_string());
    let migrations = paths.resource_dir().map_err(text)?.join("db/sqlite");
    set("PIKKU_MIGRATIONS_DIR", folder(&migrations));
    set("PIKKU_DATABASE_FILE", folder(&settings.database_file));
    if let Some(preview) = settings.preview {
        set("JOB_APPLIER_PREVIEW", preview);
    }

    if candidate {
        set("JOB_APPLIER_LOG", log_name.into());
    }

    let log_file = settings.data_dir.join(log_name);
    let mut log = std::fs::File::create(&log_file).map_err(text)?;
    let see_log = format!("Details are in {}.", log_file.display());
    let data_dir = settings.data_dir;
    let command = {
        let data_dir = data_dir.clone();
        move |app: &AppHandle| -> Result<Command, String> {
            let server = crate::sidecar(app).map_err(text)?;
            Ok(server.envs(vars.clone()).current_dir(&data_dir))
        }
    };

    // The server does not migrate by itself, and must not serve before this.
    let in_use = Failed::new(
        "DATA_FOLDER_IN_USE",
        format!(
            "Another Job Applier server is already using the data folder {}. Quit it, then try again.",
            data_dir.display()
        ),
    );
    let version = app.package_info().version.to_string();
    let prepared = {
        let (app, command) = (app.clone(), command.clone());
        let mut log = log.try_clone().map_err(text)?;
        tauri::async_runtime::spawn_blocking(move || {
            let server = || command(&app).map(Into::into);
            prepare::prepare(server, &data_dir, &migrations, &version, &mut log)
        })
    };
    prepared.await.map_err(text)?.map_err(|failure| match failure {
        Failure::InUse => in_use.clone(),
        Failure::Newer => Failed::new(
            "DATA_IS_NEWER",
            "Your data was last used by a newer Job Applier. This version left it as it is and did not start. Update this app below, or open the newer Job Applier.",
        ),
        Failure::Copy => Failed::new(
            "BACKUP_FAILED",
            format!("Job Applier could not make a safety copy of its database, so it changed nothing and did not start. Check that the disk has room. {see_log}"),
        ),
        Failure::Migration => Failed::new(
            "MIGRATION_FAILED",
            format!("Job Applier could not prepare its database, so it did not start. {see_log}"),
        ),
    })?;

    let (mut events, child) = command(app).map_err(text)?.spawn().map_err(text)?;
    let start = {
        let mut slot = slot(app);
        slot.child = Some(child);
        slot.after = After::Report;
        slot.start += 1;
        slot.start
    };

    let slow = app.clone();
    let slow_failed = Failed::new(
        "START_TIMEOUT",
        format!("Job Applier did not finish starting. {see_log}"),
    );
    std::thread::spawn(move || {
        std::thread::sleep(READY_TIMEOUT);
        let same = slot(&slow).start == start;
        if same && matches!(window::now(&slow), window::Now::Starting) {
            stop(&slow);
            window::fail(&slow, slow_failed);
        }
    });

    while let Some(event) = events.recv().await {
        match event {
            CommandEvent::Stdout(bytes) | CommandEvent::Stderr(bytes) => {
                let _ = log.write_all(&bytes);
                let _ = log.write_all(b"\n");
                if String::from_utf8_lossy(&bytes).contains(READY) {
                    let url = format!("http://127.0.0.1:{port}/app");
                    if window::ready(app, url.parse().map_err(text)?) {
                        update::server_ready(app);
                    }
                }
            }
            CommandEvent::Terminated(ended) => {
                let after = {
                    let mut slot = slot(app);
                    // Gone already, so there is nothing left to signal. An empty slot
                    // means `stop` ended it, and whoever called that reports why.
                    if slot.child.take().is_none() {
                        return Ok(());
                    }
                    std::mem::take(&mut slot.after)
                };
                match after {
                    After::Nothing => return Ok(()),
                    After::StartAgain => {
                        again(app);
                        return Ok(());
                    }
                    After::Report if ended.code == Some(DATA_FOLDER_IN_USE) => return Err(in_use),
                    After::Report => {
                        return Err(Failed::new(
                            "SERVER_STOPPED",
                            format!("The Job Applier server stopped. {see_log}"),
                        ))
                    }
                }
            }
            _ => {}
        }
    }
    Ok(())
}

/// `preferred` when nothing uses it, else one the system picks.
fn free_port(preferred: Option<u16>) -> std::io::Result<u16> {
    if let Some(port) = preferred.filter(|port| TcpListener::bind(("127.0.0.1", *port)).is_ok()) {
        return Ok(port);
    }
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
    use std::net::TcpStream;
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
    fn a_port_in_use_is_left_to_its_program() {
        let held = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let port = held.local_addr().unwrap().port();
        assert_ne!(free_port(Some(port)).unwrap(), port);
        drop(held);
        // A program that another test starts at this moment shares the socket until it runs.
        // Asked by connecting: a socket bound here to find out could be shared the same way.
        let released = Instant::now();
        while TcpStream::connect(("127.0.0.1", port)).is_ok() {
            assert!(released.elapsed() < Duration::from_secs(5), "{port} is still held");
            std::thread::sleep(Duration::from_millis(5));
        }
        assert_eq!(free_port(Some(port)).unwrap(), port);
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
