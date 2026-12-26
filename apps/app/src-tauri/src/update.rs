//! Finds, checks and installs a new version of the whole app.
//!
//! It works from this process alone, so a release whose server never starts can
//! still be replaced by the next one. `carry_out` holds the order of an update;
//! `Host` (`host.rs`) stops and starts the server; Tauri's updater downloads,
//! checks the signature and swaps the bundle.

use std::future::Future;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::Serialize;
use serde_json::{json, Value};
use tauri::{AppHandle, Manager, Url};
use tauri_plugin_updater::{Error, Update, UpdaterExt};

use crate::host::{self, Host, WindowOwned, Work};
use crate::location::{self, Place};
use crate::window::{self, Now};
use crate::{invite, menu, settings};

const CHECK_EVERY: Duration = Duration::from_secs(6 * 60 * 60);
/// Room kept free besides the safety copy: the download, both apps and some slack.
const SPARE: u64 = 500 * 1024 * 1024;
/// In `plugins.updater.pubkey` until the owner makes the real key. See docs/mac-release.md.
const PLACEHOLDER: &str = "REPLACE_WITH_THE_UPDATER_PUBLIC_KEY";

#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum Problem {
    Offline,
    InviteMissing,
    InviteRefused,
    /// The Keychain would not keep the code.
    InviteNotSaved,
    Signature,
    Download,
    /// Work did not finish in time, or the page has unsaved changes.
    Busy,
    /// The server did not end when asked. It is never forced.
    Stop,
    Port,
    Disk,
    Install,
    /// The old app could not be put back either.
    Reinstall,
    /// The server that started is not the one this app came with.
    WrongServer,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum Off {
    Preview,
    /// This build has no updater key yet.
    NoKey,
    #[serde(untagged)]
    Place(Place),
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
#[serde(tag = "phase", rename_all = "kebab-case")]
pub enum Phase {
    Idle,
    Checking,
    Waiting { working: u32, unsaved: bool },
    Downloading { percent: Option<u8> },
    Stopping,
    Installing,
}

#[derive(Default)]
pub struct Updates(Mutex<Inner>);

struct Inner {
    phase: Phase,
    found: Option<Update>,
    problem: Option<Problem>,
    checked_ms: Option<u64>,
    unsaved: bool,
}

impl Default for Inner {
    fn default() -> Self {
        Inner {
            phase: Phase::Idle,
            found: None,
            problem: None,
            checked_ms: None,
            unsaved: false,
        }
    }
}

fn with<T>(app: &AppHandle, change: impl FnOnce(&mut Inner) -> T) -> T {
    change(&mut app.state::<Updates>().0.lock().unwrap())
}

/// Takes the one place for a check or an update. False when it is taken.
fn begin(app: &AppHandle, phase: Phase) -> bool {
    with(app, |inner| {
        let free = inner.phase == Phase::Idle;
        if free {
            inner.phase = phase;
            inner.problem = None;
        }
        free
    })
}

/// An update is past the point where the window or the server may be restarted by hand.
pub fn installing(app: &AppHandle) -> bool {
    with(app, |inner| {
        !matches!(inner.phase, Phase::Idle | Phase::Checking)
    })
}

/// Only the separate UpdateTest build has this identifier.
pub fn is_test(app: &AppHandle) -> bool {
    app.config().identifier.ends_with(".updatetest")
}

fn setting(app: &AppHandle) -> &Value {
    app.config()
        .plugins
        .0
        .get("updater")
        .unwrap_or(&Value::Null)
}

fn off(app: &AppHandle) -> Option<Off> {
    // Read each time: the launch file may have changed since a failed start.
    let file = settings::launch_file(app);
    if file.map_or(true, |file| {
        settings::preview(&settings::environment(), &file)
    }) {
        return Some(Off::Preview);
    }
    match setting(app)["pubkey"].as_str() {
        None | Some("" | PLACEHOLDER) => return Some(Off::NoKey),
        Some(_) => {}
    }
    let executable = tauri::process::current_binary(&app.env()).ok()?;
    location::refused(&executable).map(Off::Place)
}

/// The update server. Every address used must be on it, because each request
/// carries the invite code.
fn gate(app: &AppHandle) -> Option<Url> {
    setting(app)["endpoints"][0].as_str()?.parse().ok()
}

/// The updater picks this provider too, but only once it makes its first request.
#[allow(deprecated)]
pub fn tls() {
    if rustls::crypto::CryptoProvider::get_default().is_none() {
        let _ = rustls::crypto::ring::default_provider().install_default();
    }
}

/// A stalled connection ends. A slow one does not. The code never follows a redirect.
fn client(builder: reqwest::ClientBuilder) -> reqwest::ClientBuilder {
    builder
        .connect_timeout(Duration::from_secs(20))
        .read_timeout(Duration::from_secs(60))
        .redirect(reqwest::redirect::Policy::none())
}

/// Asks whether the code works. The updater reports every refusal as "no release",
/// so this has to come first.
async fn invited(gate: &Url, code: &str) -> Result<(), Problem> {
    tls();
    let ask = async {
        client(reqwest::Client::builder())
            .build()?
            .get(gate.join("/v1/invite").expect("a path"))
            .bearer_auth(code)
            .send()
            .await
    };
    match ask.await.map(|answer| answer.status().as_u16()) {
        Ok(204) => Ok(()),
        Ok(401 | 403) => Err(Problem::InviteRefused),
        _ => Err(Problem::Offline),
    }
}

async fn ask(app: &AppHandle) -> Result<Option<Update>, Problem> {
    let gate = gate(app).ok_or(Problem::Offline)?;
    let code = invite::read(app).ok_or(Problem::InviteMissing)?;
    invited(&gate, &code).await?;
    let updater = app
        .updater_builder()
        .header("Authorization", format!("Bearer {code}"))
        .map(|builder| builder.configure_client(client))
        .and_then(|builder| builder.build())
        .map_err(problem)?;
    let found = updater
        .check()
        .await
        .map_err(|error| match problem(error) {
            Problem::Signature => Problem::Signature,
            _ => Problem::Offline,
        })?;
    match found {
        // The download would carry the code to whatever address the answer names.
        Some(update) if update.download_url.origin() != gate.origin() => Err(Problem::Signature),
        found => Ok(found),
    }
}

fn problem(error: Error) -> Problem {
    eprintln!("update: {error}");
    match error {
        Error::Minisign(_)
        | Error::Base64(_)
        | Error::SignatureUtf8(_)
        | Error::SignedVersionMismatch { .. }
        | Error::MissingSignedVersion => Problem::Signature,
        Error::PreviousAppNotRestored(_) => Problem::Reinstall,
        Error::Network(ref why) if why.contains("401") || why.contains("403") => {
            Problem::InviteRefused
        }
        Error::Network(_) | Error::Reqwest(_) | Error::ReleaseNotFound => Problem::Download,
        _ => Problem::Install,
    }
}

/// Checks on launch and then every few hours.
pub fn watch(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        loop {
            check(&app).await;
            tokio::time::sleep(CHECK_EVERY).await;
        }
    });
}

pub async fn check(app: &AppHandle) {
    if off(app).is_some() || !begin(app, Phase::Checking) {
        return;
    }
    let answer = ask(app).await;
    with(app, |inner| {
        inner.phase = Phase::Idle;
        match answer {
            Ok(found) => {
                inner.found = found;
                inner.checked_ms = now_ms();
            }
            Err(problem) => inner.problem = Some(problem),
        }
    });
    menu::update(app, found_version(app));
    report(app).await;
}

fn now_ms() -> Option<u64> {
    let since = SystemTime::now().duration_since(UNIX_EPOCH).ok()?;
    since.as_millis().try_into().ok()
}

fn found_version(app: &AppHandle) -> Option<String> {
    with(app, |inner| {
        inner.found.as_ref().map(|found| found.version.clone())
    })
}

/// Tells the server what was found, for a browser tab to show.
async fn report(app: &AppHandle) {
    let Now::Ready(server) = window::now(app) else {
        return;
    };
    let found = with(app, |inner| {
        inner.checked_ms?;
        Some(match &inner.found {
            Some(found) => json!({
                "latest": found.version,
                "notes": found.body.as_ref().map(|notes| notes.chars().take(5000).collect::<String>()),
            }),
            None => json!({ "latest": null, "notes": null }),
        })
    });
    if let Some(found) = found {
        let _ = host::post(&server, "/editor/updates/found", found).await;
    }
}

/// The server answers. If an update held work back, before this start or before a
/// failed attempt, it goes on now.
pub fn server_ready(app: &AppHandle) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let Now::Ready(server) = window::now(&app) else {
            return;
        };
        let Ok(answer) = host::post(&server, "/editor/updates/finish", json!({})).await else {
            return;
        };
        if answer["installed"] != app.package_info().version.to_string() {
            with(&app, |inner| inner.problem = Some(Problem::WrongServer));
        }
        report(&app).await;
    });
}

/// The files an update brings, apart from the server that has to make way for them.
pub trait Package: Sync {
    /// Whether the app can be replaced here and there is room for it.
    fn fits(&self) -> Result<(), Problem>;
    /// Downloads the archive and checks its signature.
    fn download(
        &self,
        progress: impl Fn(Option<u8>) + Send + Sync,
    ) -> impl Future<Output = Result<Vec<u8>, Problem>> + Send;
    /// Checks the signature again and swaps the whole app, or leaves the old one.
    fn swap(&self, archive: Vec<u8>) -> Result<(), Problem>;
}

pub struct Waits {
    /// How long a step may keep an update waiting.
    pub work: Duration,
    /// How often to look, which also renews the hold.
    pub look: Duration,
    /// How often to renew the hold during the download.
    pub renew: Duration,
}

const WAITS: Waits = Waits {
    work: Duration::from_secs(10 * 60),
    look: Duration::from_secs(2),
    renew: Duration::from_secs(30),
};

/// The whole update, in order. After an error the old app is in place and running,
/// and held work has been let go.
pub async fn carry_out(
    host: &impl Host,
    package: &impl Package,
    waits: &Waits,
    unsaved: impl Fn() -> bool + Send + Sync,
    say: impl Fn(Phase) + Send + Sync,
) -> Result<(), Problem> {
    package.fits()?;
    let safe = async {
        wait_for_work(host, waits, &unsaved, &say).await?;
        say(Phase::Downloading { percent: None });
        let archive = {
            let download = package.download(|percent| say(Phase::Downloading { percent }));
            tokio::pin!(download);
            loop {
                tokio::select! {
                    done = &mut download => break done?,
                    // A lapsed hold is noticed by the wait below.
                    () = tokio::time::sleep(waits.renew) => { let _ = host.hold().await; }
                }
            }
        };
        wait_for_work(host, waits, &unsaved, &say).await?;
        Ok(archive)
    };
    let archive = match safe.await {
        Ok(archive) => archive,
        Err(problem) => {
            host.release().await;
            return Err(problem);
        }
    };
    say(Phase::Stopping);
    match host.stop().await {
        // The server was asked to end and will. `Host` starts it again after that.
        Err(Problem::Stop) => return Err(Problem::Stop),
        Err(problem) => {
            host.start();
            return Err(problem);
        }
        Ok(()) => {}
    }
    say(Phase::Installing);
    package.swap(archive).inspect_err(|_| host.start())
}

/// Returns once new work is held back and nothing is running or unsaved.
async fn wait_for_work(
    host: &impl Host,
    waits: &Waits,
    unsaved: &(impl Fn() -> bool + Sync),
    say: &(impl Fn(Phase) + Sync),
) -> Result<(), Problem> {
    let asked = tokio::time::Instant::now();
    loop {
        let work = host.hold().await;
        let unsaved = unsaved();
        let working = match work {
            Ok(Work::NoServer) => return Ok(()),
            Ok(Work::Running(0)) if !unsaved => return Ok(()),
            Ok(Work::Running(working)) => working,
            Err(()) => 0,
        };
        if asked.elapsed() >= waits.work {
            return Err(Problem::Busy);
        }
        say(Phase::Waiting { working, unsaved });
        tokio::time::sleep(waits.look).await;
    }
}

struct Found<'a> {
    app: &'a AppHandle,
    update: Update,
}

impl Package for Found<'_> {
    fn fits(&self) -> Result<(), Problem> {
        let places = settings::places(self.app);
        let executable = tauri::process::current_binary(&self.app.env()).ok();
        let here = executable.as_deref().and_then(location::bundle);
        let room = |path: &Path, needed: u64| {
            location::volume(path).is_none_or(|volume| volume.free >= needed)
        };
        // The download is unpacked in the temporary folder.
        let fits = room_for_a_copy(places).is_none_or(|(data, needed)| room(&data, needed))
            && room(&std::env::temp_dir(), SPARE)
            && here.is_none_or(|app| room(&app, SPARE));
        fits.then_some(()).ok_or(Problem::Disk)
    }

    async fn download(
        &self,
        progress: impl Fn(Option<u8>) + Send + Sync,
    ) -> Result<Vec<u8>, Problem> {
        let mut read = 0u64;
        self.update
            .download(
                |chunk, total| {
                    read += chunk as u64;
                    let percent = |total| (read * 100).checked_div(total).unwrap_or(0).min(100);
                    progress(total.map(|total| percent(total) as u8));
                },
                || {},
            )
            .await
            .map_err(problem)
    }

    fn swap(&self, archive: Vec<u8>) -> Result<(), Problem> {
        self.update
            .install(archive)
            .map_err(|error| match problem(error) {
                known @ (Problem::Signature | Problem::Reinstall) => known,
                _ => Problem::Install,
            })
    }
}

/// The data folder and what it needs free. Settings that are wrong stop the server and
/// not the update, which may be what repairs them.
fn room_for_a_copy(places: Result<(PathBuf, PathBuf), String>) -> Option<(PathBuf, u64)> {
    let (data, database) = places.ok()?;
    let needed = with_wal(&database) + SPARE;
    Some((data, needed))
}

/// What a safety copy of the database can take.
fn with_wal(database: &Path) -> u64 {
    let mut wal = database.as_os_str().to_owned();
    wal.push("-wal");
    [database.to_path_buf(), PathBuf::from(wal)]
        .iter()
        .filter_map(|file| Some(std::fs::metadata(file).ok()?.len()))
        .sum()
}

pub fn install(app: &AppHandle) {
    let update = with(app, |inner| inner.found.clone());
    let Some(update) = update else { return };
    let waiting = Phase::Waiting {
        working: 0,
        unsaved: false,
    };
    if off(app).is_some() || !begin(app, waiting) {
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let package = Found { app: &app, update };
        let done = carry_out(
            &WindowOwned(app.clone()),
            &package,
            &WAITS,
            || with(&app, |inner| inner.unsaved),
            |phase| with(&app, |inner| inner.phase = phase),
        )
        .await;
        match done {
            Ok(()) => app.request_restart(),
            Err(problem) => with(&app, |inner| {
                inner.phase = Phase::Idle;
                inner.problem = Some(problem);
            }),
        }
    });
}

/// The page is gone, and any unsaved change in it with it.
pub fn page_left(app: &AppHandle) {
    with(app, |inner| inner.unsaved = false);
}

/// The system's name and version, for a bug report.
fn system() -> &'static str {
    static SYSTEM: std::sync::OnceLock<String> = std::sync::OnceLock::new();
    SYSTEM.get_or_init(|| {
        let asked = std::process::Command::new("/usr/bin/sw_vers")
            .arg("-productVersion")
            .output();
        let version = asked.map(|output| String::from_utf8_lossy(&output.stdout).trim().to_string());
        format!("macOS {}", version.as_deref().unwrap_or("unknown"))
    })
}

pub fn state(app: &AppHandle) -> Value {
    let (page, message) = window::described(app);
    let off = off(app);
    with(app, |inner| {
        let mut state = json!({
            "installed": app.package_info().version.to_string(),
            "system": system(),
            "off": off,
            "latest": inner.found.as_ref().map(|found| &found.version),
            "notes": inner.found.as_ref().and_then(|found| found.body.as_ref()),
            "problem": inner.problem,
            "checkedMs": inner.checked_ms,
            "page": page,
            "message": message,
        });
        if let (Value::Object(state), Ok(Value::Object(phase))) =
            (&mut state, serde_json::to_value(inner.phase))
        {
            state.extend(phase);
        }
        state
    })
}

#[tauri::command]
pub fn update_state(app: AppHandle) -> Value {
    state(&app)
}

#[tauri::command]
pub async fn update_check(app: AppHandle) -> Value {
    check(&app).await;
    state(&app)
}

#[tauri::command]
pub fn update_install(app: AppHandle) -> Value {
    install(&app);
    state(&app)
}

/// Keeps a code only once the update server has accepted it.
#[tauri::command]
pub async fn update_invite(app: AppHandle, code: String) -> Value {
    let code = code.trim();
    let kept = match gate(&app) {
        _ if off(&app).is_some() => return state(&app),
        _ if !invite::valid(code) => Err(Problem::InviteRefused),
        None => Err(Problem::Offline),
        Some(gate) => invited(&gate, code).await.and_then(|()| {
            invite::save(&app, code).map_err(|error| {
                eprintln!("invite: {error}");
                Problem::InviteNotSaved
            })
        }),
    };
    match kept {
        Ok(()) => check(&app).await,
        Err(problem) => with(&app, |inner| inner.problem = Some(problem)),
    }
    state(&app)
}

#[tauri::command]
pub fn update_unsaved(app: AppHandle, unsaved: bool) {
    with(&app, |inner| inner.unsaved = unsaved);
}

/// Opens the person's own download page in the browser, for an update by hand.
#[tauri::command]
pub fn update_by_hand(app: AppHandle) {
    let page = gate(&app)
        .zip(invite::read(&app))
        .and_then(|(gate, code)| gate.join(&format!("/install/{code}")).ok());
    if let (None, Some(page)) = (off(&app).filter(|off| !matches!(off, Off::Place(_))), page) {
        window::browse(&page);
    }
}

/// Tries to start the server again after it could not start.
#[tauri::command]
pub fn server_retry(app: AppHandle) -> Value {
    if !installing(&app) {
        crate::server::again(&app);
    }
    state(&app)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::Arc;

    /// Records what an update does, in order. `work` is what each look at the
    /// running work finds; the last answer repeats.
    #[derive(Default)]
    struct Fake {
        did: Mutex<Vec<String>>,
        work: Mutex<Vec<Result<Work, ()>>>,
        fits: Option<Problem>,
        download: Option<Problem>,
        stop: Option<Problem>,
        swap: Option<Problem>,
        download_takes: Duration,
    }

    impl Fake {
        fn did(&self, what: &str) {
            let mut did = self.did.lock().unwrap();
            // Waiting looks many times. Only the change matters.
            if did.last().is_none_or(|last| last != what) {
                did.push(what.into());
            }
        }
        fn list(&self) -> String {
            self.did.lock().unwrap().join(" ")
        }
    }

    fn result(problem: Option<Problem>) -> Result<(), Problem> {
        problem.map_or(Ok(()), Err)
    }

    impl Host for Fake {
        async fn hold(&self) -> Result<Work, ()> {
            self.did("hold");
            let mut work = self.work.lock().unwrap();
            if work.len() > 1 {
                return work.remove(0);
            }
            work.first().copied().unwrap_or(Ok(Work::Running(0)))
        }
        async fn release(&self) {
            self.did("release");
        }
        async fn stop(&self) -> Result<(), Problem> {
            self.did("stop");
            result(self.stop)
        }
        fn start(&self) {
            self.did("start");
        }
    }

    impl Package for Fake {
        fn fits(&self) -> Result<(), Problem> {
            self.did("fits");
            result(self.fits)
        }
        async fn download(
            &self,
            progress: impl Fn(Option<u8>) + Send + Sync,
        ) -> Result<Vec<u8>, Problem> {
            self.did("download");
            progress(Some(50));
            tokio::time::sleep(self.download_takes).await;
            result(self.download).map(|()| b"archive".to_vec())
        }
        fn swap(&self, archive: Vec<u8>) -> Result<(), Problem> {
            assert_eq!(archive, b"archive");
            self.did("swap");
            result(self.swap)
        }
    }

    const QUICK: Waits = Waits {
        work: Duration::from_millis(80),
        look: Duration::from_millis(5),
        renew: Duration::from_millis(10),
    };

    fn update(fake: &Fake, unsaved: impl Fn() -> bool + Send + Sync) -> Result<(), Problem> {
        tauri::async_runtime::block_on(carry_out(fake, fake, &QUICK, unsaved, |_| {}))
    }

    #[test]
    fn the_server_is_only_stopped_after_the_archive_is_checked_and_work_has_ended() {
        let fake = Fake {
            work: Mutex::new(vec![Err(()), Ok(Work::Running(2)), Ok(Work::Running(0))]),
            ..Fake::default()
        };
        assert_eq!(update(&fake, || false), Ok(()));
        // The new app's own start lets work go on, so nothing is released here.
        assert_eq!(fake.list(), "fits hold download hold stop swap");
    }

    #[test]
    fn without_a_server_the_update_goes_on() {
        let fake = Fake {
            work: Mutex::new(vec![Ok(Work::NoServer)]),
            ..Fake::default()
        };
        assert_eq!(update(&fake, || true), Ok(()));
        assert_eq!(fake.list(), "fits hold download hold stop swap");
    }

    #[test]
    fn a_step_that_does_not_end_stops_the_update_and_lets_work_go_on() {
        for work in [Ok(Work::Running(1)), Err(())] {
            let fake = Fake {
                work: Mutex::new(vec![work]),
                ..Fake::default()
            };
            assert_eq!(update(&fake, || false), Err(Problem::Busy));
            assert_eq!(fake.list(), "fits hold release");
        }
        // Work that began during the download, because the hold had lapsed.
        let fake = Fake {
            work: Mutex::new(vec![Ok(Work::Running(0)), Ok(Work::Running(1))]),
            ..Fake::default()
        };
        assert_eq!(update(&fake, || false), Err(Problem::Busy));
        assert_eq!(fake.list(), "fits hold download hold release");
    }

    #[test]
    fn unsaved_changes_are_waited_for() {
        assert_eq!(update(&Fake::default(), || true), Err(Problem::Busy));
        let saved = Arc::new(AtomicBool::new(false));
        let later = saved.clone();
        std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(30));
            later.store(true, Ordering::SeqCst);
        });
        let fake = Fake::default();
        assert_eq!(update(&fake, || !saved.load(Ordering::SeqCst)), Ok(()));
    }

    #[test]
    fn the_hold_is_renewed_during_a_long_download() {
        let fake = Fake {
            download_takes: Duration::from_millis(60),
            ..Fake::default()
        };
        assert_eq!(update(&fake, || false), Ok(()));
        assert_eq!(fake.list(), "fits hold download hold stop swap");
        // `did` folds repeats, so ask with work that only appears in the middle.
        let fake = Fake {
            download_takes: Duration::from_millis(60),
            work: Mutex::new(vec![Ok(Work::Running(0)), Err(()), Ok(Work::Running(0))]),
            ..Fake::default()
        };
        assert_eq!(update(&fake, || false), Ok(()));
        assert_eq!(fake.work.lock().unwrap().len(), 1);
    }

    #[test]
    fn every_failure_leaves_the_old_app_running() {
        let failed = |fake: Fake, problem| {
            assert_eq!(update(&fake, || false), Err(problem));
            fake.list()
        };
        let base = Fake::default;
        let fits = Fake {
            fits: Some(Problem::Disk),
            ..base()
        };
        assert_eq!(failed(fits, Problem::Disk), "fits");
        for problem in [
            Problem::Signature,
            Problem::Download,
            Problem::InviteRefused,
        ] {
            let download = Fake {
                download: Some(problem),
                ..base()
            };
            assert_eq!(failed(download, problem), "fits hold download release");
        }
        // Still ending: starting another now would put two servers on one database.
        let stop = Fake {
            stop: Some(Problem::Stop),
            ..base()
        };
        assert_eq!(failed(stop, Problem::Stop), "fits hold download hold stop");
        let port = Fake {
            stop: Some(Problem::Port),
            ..base()
        };
        assert_eq!(
            failed(port, Problem::Port),
            "fits hold download hold stop start"
        );
        let swap = Fake {
            swap: Some(Problem::Install),
            ..base()
        };
        assert_eq!(
            failed(swap, Problem::Install),
            "fits hold download hold stop swap start"
        );
    }

    /// Answers one request with `reply` and gives back what was asked.
    fn answer(reply: &'static str) -> (Url, std::thread::JoinHandle<String>) {
        use std::io::{Read, Write};
        let listener = std::net::TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let url = format!("http://{}/v1/updates/x", listener.local_addr().unwrap());
        let asked = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut request = [0u8; 4096];
            let read = stream.read(&mut request).unwrap();
            stream.write_all(reply.as_bytes()).unwrap();
            String::from_utf8_lossy(&request[..read]).into_owned()
        });
        (url.parse().unwrap(), asked)
    }

    #[test]
    fn the_code_goes_in_the_header_and_a_refusal_is_told_from_being_offline() {
        for (reply, expected) in [
            (
                "HTTP/1.1 204 No Content

",
                Ok(()),
            ),
            (
                "HTTP/1.1 401 Unauthorized
Content-Length: 0

",
                Err(Problem::InviteRefused),
            ),
            (
                "HTTP/1.1 500 Oops
Content-Length: 0

",
                Err(Problem::Offline),
            ),
            // A redirect would take the code somewhere else.
            (
                "HTTP/1.1 302 Found
Location: http://127.0.0.1:9/
Content-Length: 0

",
                Err(Problem::Offline),
            ),
        ] {
            let (url, asked) = answer(reply);
            let got = tauri::async_runtime::block_on(invited(&url, "k7q2m9x4b8n3v6c1z5t0"));
            assert_eq!(got, expected, "{reply}");
            let asked = asked.join().unwrap().to_lowercase();
            assert!(asked.starts_with("get /v1/invite http"), "{asked}");
            assert!(
                asked.contains("authorization: bearer k7q2m9x4b8n3v6c1z5t0"),
                "{asked}"
            );
        }
        let nobody = "http://127.0.0.1:9/".parse().unwrap();
        let got = tauri::async_runtime::block_on(invited(&nobody, "k7q2m9x4b8n3v6c1z5t0"));
        assert_eq!(got, Err(Problem::Offline));
    }

    #[test]
    fn the_page_gets_plain_names() {
        let text = |value: Value| value.to_string();
        assert_eq!(text(json!(Problem::InviteRefused)), r#""invite-refused""#);
        assert_eq!(text(json!(Off::NoKey)), r#""no-key""#);
        assert_eq!(
            text(json!(Off::Place(Place::MoveToApplications))),
            r#""move-to-applications""#
        );
        assert_eq!(
            text(json!(Phase::Waiting {
                working: 1,
                unsaved: false
            })),
            r#"{"phase":"waiting","unsaved":false,"working":1}"#
        );
    }

    #[test]
    fn the_room_for_a_safety_copy_counts_what_is_not_yet_in_the_database_file() {
        let folder = std::env::temp_dir().join(format!("job-applier-room-{}", std::process::id()));
        std::fs::create_dir_all(&folder).unwrap();
        std::fs::write(folder.join("pikku.db"), [0; 10]).unwrap();
        assert_eq!(with_wal(&folder.join("pikku.db")), 10);
        std::fs::write(folder.join("pikku.db-wal"), [0; 5]).unwrap();
        assert_eq!(with_wal(&folder.join("pikku.db")), 15);
        let places = (folder.clone(), folder.join("pikku.db"));
        assert_eq!(room_for_a_copy(Ok(places)), Some((folder.clone(), SPARE + 15)));
        // Settings that cannot be read do not say that the disk is full.
        assert_eq!(room_for_a_copy(Err("launch.json is broken".into())), None);
        std::fs::remove_dir_all(&folder).unwrap();
    }
}
