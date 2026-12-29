//! Where the bundled server keeps its data, and what it is told at launch.

use std::collections::HashMap;
use std::io::{ErrorKind, Read, Write};
use std::os::unix::fs::OpenOptionsExt;
use std::path::{Path, PathBuf};

use serde_json::Value;
use tauri::{AppHandle, Manager};

/// The only settings a launch may change.
pub const KEYS: [&str; 5] = [
    "JOB_APPLIER_ROOT",
    "PIKKU_DATA_DIR",
    "PIKKU_DATABASE_FILE",
    "JOB_APPLIER_PREVIEW",
    "JOB_APPLIER_PORT",
];
const SECRETS: [&str; 2] = ["BETTER_AUTH_SECRET", "PIKKU_CONTENT_SIGNING_KEY"];

#[derive(Debug)]
pub struct Settings {
    pub data_dir: PathBuf,
    pub database_file: PathBuf,
    pub root: PathBuf,
    pub preview: Option<String>,
    pub port: Option<u16>,
}

pub fn environment() -> HashMap<String, String> {
    std::env::vars_os()
        .filter_map(|(key, value)| Some((key.into_string().ok()?, value.into_string().ok()?)))
        .collect()
}

/// Only the release candidate has this identifier. It comes from `tauri.rc.conf.json`,
/// which a build adds when JOB_APPLIER_CHANNEL is `rc`.
pub fn is_candidate(app: &AppHandle) -> bool {
    app.config().identifier.ends_with(".rc")
}

/// Only Job Applier Dev has this identifier. It comes from `tauri.dev.conf.json`.
pub fn is_dev(app: &AppHandle) -> bool {
    dev(&app.config().identifier)
}

fn dev(identifier: &str) -> bool {
    identifier.ends_with(".dev")
}

/// What comes before the API's paths. The dev app's pages come from Vite, which passes on
/// what is under `/api`.
pub fn api_base(app: &AppHandle) -> &'static str {
    if is_dev(app) {
        "/api"
    } else {
        ""
    }
}

const LIVE_PORT: u16 = 7204;

/// Where `dev:live` serves its pages, unless the environment names another port.
pub fn dev_port(env: &HashMap<String, String>) -> Result<u16, String> {
    allowed_or(env, LIVE_PORT)
}

/// The port of a dev app that shows something else than the running `dev:live`, such as a test.
pub fn test_copy(app: &AppHandle) -> Option<u16> {
    let port = dev_port(&environment()).ok()?;
    (is_dev(app) && port != LIVE_PORT).then_some(port)
}

/// The port the environment names, or `usual`.
fn allowed_or(env: &HashMap<String, String>, usual: u16) -> Result<u16, String> {
    let named = env.get("JOB_APPLIER_PORT").filter(|port| !port.is_empty());
    named.map_or(Ok(usual), |port| allowed_port(port))
}

fn allowed_port(text: &str) -> Result<u16, String> {
    match text.parse::<u16>() {
        Ok(port) if port != 0 && port != 7104 => Ok(port),
        _ => Err(format!("JOB_APPLIER_PORT cannot be {text}.")),
    }
}

/// The candidate's usual port. A release takes any free one, and `dev:live` 7204 and 7205.
pub const CANDIDATE_PORT: u16 = 7304;

/// Where `dev:live` serves the newest pages for the release candidate's own server: the port
/// after the server's. `None` for every other app, and for a candidate that had to take
/// another port than its own, because those pages would speak to someone else's server.
pub fn live_pages_port(app: &AppHandle, server: u16) -> Option<u16> {
    let own = allowed_or(&environment(), CANDIDATE_PORT).ok()?;
    pages_port(is_candidate(app), own, server)
}

fn pages_port(candidate: bool, own: u16, server: u16) -> Option<u16> {
    (candidate && server == own).then(|| own.checked_add(1)).flatten()
}

/// Where the server's output goes, in the data folder.
pub fn log_name(candidate: bool) -> &'static str {
    if candidate {
        "server-rc.log"
    } else {
        "server.log"
    }
}

/// Named after the app, so the UpdateTest build never reads the real one's.
pub fn launch_file(app: &AppHandle) -> Result<PathBuf, String> {
    let folder = app.path().data_dir().map_err(|error| error.to_string())?;
    Ok(folder.join(&app.package_info().name).join("launch.json"))
}

/// This app's settings. `Data` has a folder of its own: its parent also holds
/// `launch.json` and whatever else the person keeps there, which the app never touches.
pub fn of(app: &AppHandle) -> Result<Settings, String> {
    let launch_file = launch_file(app)?;
    let settings = resolve(&environment(), &launch_file, &launch_file.with_file_name("Data"))?;
    if is_candidate(app) {
        let support = app.path().data_dir().map_err(|error| error.to_string())?;
        confine(&settings, &support, &app.package_info().name)?;
    }
    Ok(settings)
}

/// Keeps the release candidate in a folder of its own, whatever its settings or a link
/// say, so that it can never open the data of the app the person uses.
fn confine(settings: &Settings, support: &Path, name: &str) -> Result<(), String> {
    let own = real(support)?.join(name);
    for place in [
        settings.data_dir.clone(),
        settings.root.clone(),
        settings.database_file.clone(),
        real(&settings.root.join("local"))?,
        real(&settings.root.join("outputs"))?,
    ] {
        if !place.starts_with(&own) {
            return Err(format!(
                "{} is outside {}. The release candidate only opens its own test data, so it did not start.",
                place.display(),
                own.display()
            ));
        }
    }
    Ok(())
}

/// The data folder and the database, as the server gets them.
pub fn places(app: &AppHandle) -> Result<(PathBuf, PathBuf), String> {
    let settings = of(app)?;
    Ok((settings.data_dir, settings.database_file))
}

/// Whether this is a preview, from the same source as `resolve`. It also answers
/// when the other settings are wrong, and a file it cannot read counts as one.
pub fn preview(env: &HashMap<String, String>, launch_file: &Path) -> bool {
    let set = |key: &str| env.get(key).is_some_and(|value| !value.is_empty());
    if KEYS.iter().any(|key| set(key)) {
        return set("JOB_APPLIER_PREVIEW");
    }
    match std::fs::read_to_string(launch_file) {
        Ok(text) => text.contains("JOB_APPLIER_PREVIEW"),
        Err(error) => error.kind() != ErrorKind::NotFound || launch_file.is_symlink(),
    }
}

/// The environment, or `launch.json` when the environment names none of `KEYS`,
/// which is how it is when the app is opened from Finder. The two are never
/// mixed, so a test run cannot pick up a saved path to real data.
pub fn resolve(
    env: &HashMap<String, String>,
    launch_file: &Path,
    default_dir: &Path,
) -> Result<Settings, String> {
    let mut given: HashMap<&str, String> = KEYS
        .iter()
        .filter_map(|key| Some((*key, env.get(*key).filter(|v| !v.is_empty())?.clone())))
        .collect();
    if given.is_empty() {
        given = read_launch_file(launch_file)?;
    }

    let port = given.get("JOB_APPLIER_PORT").map(|port| allowed_port(port)).transpose()?;
    let path = |key: &str, file: bool| -> Result<Option<PathBuf>, String> {
        let Some(value) = given.get(key) else {
            return Ok(None);
        };
        let path = PathBuf::from(value);
        let found = if file { path.is_file() } else { path.is_dir() };
        if !path.is_absolute() || !found {
            return Err(format!(
                "{key} points to {value}, which is not there. Job Applier did not start, so that no empty data is created in its place."
            ));
        }
        Ok(Some(path))
    };
    let root = path("JOB_APPLIER_ROOT", false)?;
    let data = path("PIKKU_DATA_DIR", false)?;
    let database = path("PIKKU_DATABASE_FILE", true)?;
    if root.is_some() != data.is_some() {
        return Err("JOB_APPLIER_ROOT and PIKKU_DATA_DIR must be set together or not at all. Job Applier did not start.".into());
    }
    let chosen = root.is_some();
    let data_dir = real(&data.unwrap_or_else(|| default_dir.to_path_buf()))?;
    let root = match root {
        Some(root) => real(&root)?,
        None => data_dir.clone(),
    };
    let database_file = real(&database.unwrap_or_else(|| data_dir.join("pikku.db")))?;
    if chosen && !database_file.is_file() {
        return Err(format!(
            "There is no database at {}. Job Applier did not start, so that no empty data is created in its place.",
            database_file.display()
        ));
    }
    // `local` and `outputs` are what the server writes under the root.
    for place in [
        &data_dir,
        &database_file,
        &root,
        &real(&root.join("local"))?,
        &real(&root.join("outputs"))?,
    ] {
        refuse_checkout(place)?;
    }
    Ok(Settings {
        data_dir,
        database_file,
        root,
        preview: given.get("JOB_APPLIER_PREVIEW").cloned(),
        port,
    })
}

/// Whether the environment names any setting, and so replaces `launch.json`.
pub fn in_environment() -> bool {
    KEYS.iter()
        .any(|key| std::env::var_os(key).is_some_and(|value| !value.is_empty()))
}

/// Makes the default data folder on first launch. A folder that was named in the
/// settings is already there, since `resolve` refuses one that is not.
pub fn prepare(data_dir: &Path, log: &str) -> Result<(), String> {
    let probe = data_dir.join(log);
    std::fs::create_dir_all(data_dir)
        .and_then(|()| std::fs::OpenOptions::new().create(true).append(true).open(probe))
        .map(|_| ())
        .map_err(|error| {
            format!(
                "Job Applier cannot write to its data folder {}: {error}. Check the folder's permissions and the free space, then open Job Applier again.",
                data_dir.display()
            )
        })
}

/// `path` with every symlink followed, as far as it exists.
fn real(path: &Path) -> Result<PathBuf, String> {
    match path.canonicalize() {
        Ok(found) => Ok(found),
        Err(error) if error.kind() == ErrorKind::NotFound && !path.is_symlink() => {
            match (path.parent(), path.file_name()) {
                (Some(parent), Some(name)) => Ok(real(parent)?.join(name)),
                _ => Ok(path.to_path_buf()),
            }
        }
        Err(error) => Err(format!(
            "Cannot follow {}: {error}. Job Applier did not start.",
            path.display()
        )),
    }
}

/// A checkout or worktree of this repository holds data that a running tracker
/// may be using, so nothing inside one is opened.
fn refuse_checkout(path: &Path) -> Result<(), String> {
    for folder in path.ancestors() {
        // `.git` is a folder in a checkout and a file in a worktree.
        if folder.join(".git").symlink_metadata().is_err() {
            continue;
        }
        let ours = match std::fs::read_to_string(folder.join("package.json")) {
            Ok(text) => serde_json::from_str::<Value>(&text)
                .map_or(true, |package| package["name"] == "@project/root"),
            Err(error) => error.kind() != ErrorKind::NotFound,
        };
        if ours {
            return Err(format!(
                "{} is inside a Job Applier checkout ({}). The app only opens a copy kept outside it, so it did not start.",
                path.display(),
                folder.display()
            ));
        }
    }
    Ok(())
}

fn read_launch_file(file: &Path) -> Result<HashMap<&'static str, String>, String> {
    let text = match std::fs::read_to_string(file) {
        Ok(text) => text,
        Err(error) if error.kind() == ErrorKind::NotFound && !file.is_symlink() => {
            return Ok(HashMap::new())
        }
        Err(error) => return Err(format!("Cannot read {}: {error}", file.display())),
    };
    let invalid = |why: &str| format!("{} {why}. Job Applier did not start.", file.display());
    let values: serde_json::Map<String, Value> =
        serde_json::from_str(&text).map_err(|_| invalid("is not a JSON object"))?;
    let mut given = HashMap::new();
    for (name, value) in values {
        let key = KEYS
            .iter()
            .find(|key| **key == name)
            .ok_or_else(|| invalid(&format!("has the unknown setting {name}")))?;
        let value = match value {
            Value::String(text) if !text.is_empty() => text,
            Value::Number(number) => number.to_string(),
            _ => return Err(invalid(&format!("has no value for {name}"))),
        };
        given.insert(*key, value);
    }
    Ok(given)
}

/// The keys the server needs to start, made on first launch and kept in the data
/// folder, readable by this user only. The Keychain replaces this file later.
pub fn secrets(
    data_dir: &Path,
    env: &HashMap<String, String>,
) -> Result<Vec<(String, String)>, String> {
    let file = data_dir.join("secrets.json");
    let failed = |why: &dyn std::fmt::Display| format!("Cannot use {}: {why}", file.display());
    let saved: HashMap<String, String> = match std::fs::read_to_string(&file) {
        Ok(text) => serde_json::from_str(&text).map_err(|error| failed(&error))?,
        Err(error) if error.kind() == ErrorKind::NotFound => {
            let mut made = HashMap::new();
            for name in SECRETS {
                made.insert(name.to_string(), random().map_err(|error| failed(&error))?);
            }
            let text = serde_json::to_string(&made).map_err(|error| failed(&error))?;
            std::fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .mode(0o600)
                .open(&file)
                .and_then(|mut out| out.write_all(text.as_bytes()))
                .map_err(|error| failed(&error))?;
            made
        }
        Err(error) => return Err(failed(&error)),
    };
    SECRETS
        .iter()
        .map(|name| {
            env.get(*name)
                .or_else(|| saved.get(*name))
                .map(|value| (name.to_string(), value.clone()))
                .ok_or_else(|| failed(&format!("{name} is missing")))
        })
        .collect()
}

fn random() -> std::io::Result<String> {
    let mut bytes = [0u8; 32];
    std::fs::File::open("/dev/urandom")?.read_exact(&mut bytes)?;
    Ok(bytes.iter().map(|byte| format!("{byte:02x}")).collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Folder(PathBuf);
    impl Folder {
        fn new(name: &str) -> Self {
            let path = std::env::temp_dir().join(format!(
                "job-applier-settings-{name}-{}",
                std::process::id()
            ));
            let _ = std::fs::remove_dir_all(&path);
            std::fs::create_dir_all(&path).unwrap();
            Folder(path.canonicalize().unwrap())
        }
        fn path(&self) -> &str {
            self.0.to_str().unwrap()
        }
        fn launch(&self, body: &str) -> PathBuf {
            let file = self.0.join("launch.json");
            std::fs::write(&file, body).unwrap();
            file
        }
    }
    impl Drop for Folder {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn env(pairs: &[(&str, &str)]) -> HashMap<String, String> {
        pairs
            .iter()
            .map(|(key, value)| (key.to_string(), value.to_string()))
            .collect()
    }

    #[test]
    fn without_environment_or_file_the_default_folder_is_used() {
        let dir = Folder::new("default");
        let found = resolve(&env(&[]), &dir.0.join("launch.json"), Path::new("/default")).unwrap();
        assert_eq!(found.data_dir, Path::new("/default"));
        assert_eq!(found.root, Path::new("/default"));
        assert_eq!(found.database_file, Path::new("/default/pikku.db"));
        assert_eq!(found.preview, None);
        assert_eq!(found.port, None);
    }

    #[test]
    fn launch_json_is_passed_through() {
        let dir = Folder::new("file");
        let database = dir.0.join("copy.db");
        std::fs::write(&database, "").unwrap();
        let file = dir.launch(&format!(
            r#"{{"JOB_APPLIER_ROOT":"{0}","PIKKU_DATA_DIR":"{0}","PIKKU_DATABASE_FILE":"{1}","JOB_APPLIER_PREVIEW":"1","JOB_APPLIER_PORT":4567}}"#,
            dir.path(),
            database.display()
        ));
        let found = resolve(&env(&[]), &file, Path::new("/default")).unwrap();
        assert_eq!(found.data_dir, dir.0);
        assert_eq!(found.root, dir.0);
        assert_eq!(found.database_file, database);
        assert_eq!(found.preview, Some("1".into()));
        assert_eq!(found.port, Some(4567));
    }

    #[test]
    fn any_setting_in_the_environment_replaces_the_whole_file() {
        let dir = Folder::new("environment");
        let file = dir.launch(r#"{"JOB_APPLIER_PREVIEW":"from-file"}"#);
        let found = resolve(
            &env(&[("JOB_APPLIER_PORT", "4567")]),
            &file,
            Path::new("/default"),
        )
        .unwrap();
        assert_eq!(found.port, Some(4567));
        assert_eq!(found.preview, None);
    }

    #[test]
    fn a_preview_is_known_even_when_the_app_cannot_start() {
        let dir = Folder::new("preview");
        let none = dir.0.join("none");
        assert!(!preview(&env(&[]), &none));
        assert!(!preview(&env(&[("JOB_APPLIER_PREVIEW", "")]), &none));
        assert!(preview(&env(&[("JOB_APPLIER_PREVIEW", "1")]), &none));
        for body in [
            r#"{"JOB_APPLIER_PREVIEW":"1"}"#,
            r#"{"JOB_APPLIER_PREVIEW":"1","PIKKU_DATA_DIR":"/gone"}"#,
            r#"{"JOB_APPLIER_PREVIEW":"1" damaged"#,
        ] {
            assert!(preview(&env(&[]), &dir.launch(body)), "{body}");
        }
        assert!(!preview(&env(&[]), &dir.launch(r#"{"JOB_APPLIER_PORT":4567}"#)));
        // The environment replaces the whole file, here as in `resolve`.
        let file = dir.launch(r#"{"JOB_APPLIER_PREVIEW":"1"}"#);
        assert!(!preview(&env(&[("JOB_APPLIER_PORT", "4567")]), &file));
        // A file that is there and cannot be read may say anything.
        assert!(preview(&env(&[]), &dir.0));
    }

    #[test]
    fn a_missing_folder_stops_the_launch() {
        let dir = Folder::new("missing");
        let gone = dir.0.join("gone");
        let gone = gone.to_str().unwrap();
        for key in ["JOB_APPLIER_ROOT", "PIKKU_DATA_DIR", "PIKKU_DATABASE_FILE"] {
            let file = dir.launch(&format!(r#"{{"{key}":"{gone}"}}"#));
            let message = resolve(&env(&[]), &file, Path::new("/default")).unwrap_err();
            assert!(message.contains(gone), "{message}");
            assert!(resolve(&env(&[(key, gone)]), &dir.0.join("none"), Path::new("/d")).is_err());
        }
    }

    #[test]
    fn a_file_that_cannot_be_trusted_stops_the_launch() {
        let dir = Folder::new("damaged");
        for body in [
            "not json",
            "[]",
            r#"{"JOB_APPLIER_ROOTS":"/tmp"}"#,
            r#"{"JOB_APPLIER_ROOT":true}"#,
            r#"{"JOB_APPLIER_ROOT":""}"#,
            r#"{"JOB_APPLIER_ROOT":"relative/folder"}"#,
        ] {
            let file = dir.launch(body);
            assert!(
                resolve(&env(&[]), &file, Path::new("/default")).is_err(),
                "{body}"
            );
        }
    }

    #[test]
    fn port_7104_and_nonsense_are_refused() {
        let nowhere = Path::new("/nowhere/launch.json");
        for port in ["7104", "0", "http", "70000"] {
            assert!(
                resolve(&env(&[("JOB_APPLIER_PORT", port)]), nowhere, Path::new("/d")).is_err(),
                "{port}"
            );
        }
    }

    #[test]
    fn only_the_dev_app_attaches_and_it_looks_for_dev_live() {
        assert!(dev("tech.benpollack.jobapplier.dev"));
        for other in ["tech.benpollack.job-applier", "tech.benpollack.jobapplier.rc"] {
            assert!(!dev(other), "{other}");
        }
        assert_eq!(dev_port(&env(&[])), Ok(7204));
        assert_eq!(dev_port(&env(&[("JOB_APPLIER_PORT", "4567")])), Ok(4567));
        assert!(dev_port(&env(&[("JOB_APPLIER_PORT", "7104")])).is_err());
    }

    #[test]
    fn only_a_candidate_on_its_own_port_shows_live_pages() {
        assert_eq!(pages_port(true, CANDIDATE_PORT, CANDIDATE_PORT), Some(7305));
        assert_eq!(pages_port(true, CANDIDATE_PORT, 51234), None);
        assert_eq!(pages_port(false, CANDIDATE_PORT, CANDIDATE_PORT), None);
    }

    /// A folder that looks like a checkout or a worktree of this repository.
    fn checkout(dir: &Folder, git_is_a_file: bool) -> PathBuf {
        let repo = dir.0.join(if git_is_a_file { "worktree" } else { "checkout" });
        std::fs::create_dir_all(repo.join("data")).unwrap();
        std::fs::write(repo.join("package.json"), r#"{"name":"@project/root"}"#).unwrap();
        if git_is_a_file {
            std::fs::write(repo.join(".git"), "gitdir: elsewhere").unwrap();
        } else {
            std::fs::create_dir(repo.join(".git")).unwrap();
        }
        std::fs::write(repo.join("data/pikku.db"), "").unwrap();
        repo
    }

    fn launch(pairs: &[(&str, &Path)]) -> Result<Settings, String> {
        let pairs: Vec<_> = pairs
            .iter()
            .map(|(key, path)| (*key, path.to_str().unwrap()))
            .collect();
        resolve(&env(&pairs), Path::new("/nowhere"), Path::new("/default"))
    }

    #[test]
    fn nothing_inside_a_checkout_of_this_repository_is_opened() {
        use std::os::unix::fs::symlink;
        let dir = Folder::new("checkout");
        let safe = dir.0.join("safe");
        std::fs::create_dir(&safe).unwrap();
        std::fs::write(safe.join("pikku.db"), "").unwrap();
        for git_is_a_file in [false, true] {
            let repo = checkout(&dir, git_is_a_file);
            let link = dir.0.join(format!("link-{git_is_a_file}"));
            symlink(&repo, &link).unwrap();
            let database_link = dir.0.join(format!("db-{git_is_a_file}"));
            symlink(repo.join("data/pikku.db"), &database_link).unwrap();
            // A folder of its own whose files are the checkout's.
            let linked = dir.0.join(format!("linked-{git_is_a_file}"));
            std::fs::create_dir(&linked).unwrap();
            symlink(repo.join("data"), linked.join("local")).unwrap();
            for place in [repo.join("data"), link.join("data"), repo.clone(), link] {
                for refused in [
                    launch(&[("JOB_APPLIER_ROOT", &place), ("PIKKU_DATA_DIR", &safe)]),
                    launch(&[("JOB_APPLIER_ROOT", &safe), ("PIKKU_DATA_DIR", &place)]),
                ] {
                    let message = refused.unwrap_err();
                    assert!(message.contains("checkout"), "{message}");
                }
            }
            for refused in [
                launch(&[("PIKKU_DATABASE_FILE", &database_link)]),
                launch(&[("PIKKU_DATABASE_FILE", &repo.join("data/pikku.db"))]),
                launch(&[("JOB_APPLIER_ROOT", &linked), ("PIKKU_DATA_DIR", &safe)]),
            ] {
                let message = refused.unwrap_err();
                assert!(message.contains("checkout"), "{message}");
            }
        }
        // Another project's repository is not this one.
        std::fs::create_dir(safe.join(".git")).unwrap();
        std::fs::write(safe.join("package.json"), r#"{"name":"other"}"#).unwrap();
        launch(&[("JOB_APPLIER_ROOT", &safe), ("PIKKU_DATA_DIR", &safe)]).unwrap();
    }

    #[test]
    fn the_root_and_data_folders_come_together_with_an_existing_database() {
        let dir = Folder::new("pair");
        for key in ["JOB_APPLIER_ROOT", "PIKKU_DATA_DIR"] {
            let message = launch(&[(key, &dir.0)]).unwrap_err();
            assert!(message.contains("together"), "{message}");
        }
        let both = [("JOB_APPLIER_ROOT", &*dir.0), ("PIKKU_DATA_DIR", &*dir.0)];
        let message = launch(&both).unwrap_err();
        assert!(message.contains("pikku.db"), "{message}");
        std::fs::write(dir.0.join("pikku.db"), "").unwrap();
        assert_eq!(launch(&both).unwrap().database_file, dir.0.join("pikku.db"));
    }

    #[test]
    fn a_first_launch_makes_the_data_folder_and_says_when_it_cannot() {
        use std::os::unix::fs::PermissionsExt;
        let dir = Folder::new("first");
        let home = dir.0.join("Home With Spaces");
        let data = home.join("Job Applier/Data");
        let found = resolve(&env(&[]), &home.join("Job Applier/launch.json"), &data).unwrap();
        prepare(&found.data_dir, log_name(false)).unwrap();
        prepare(&found.data_dir, log_name(false)).unwrap();
        assert!(data.is_dir());

        let locked = dir.0.join("locked");
        std::fs::create_dir(&locked).unwrap();
        std::fs::set_permissions(&locked, std::fs::Permissions::from_mode(0o500)).unwrap();
        for folder in [locked.join("Data"), locked.clone()] {
            let message = prepare(&folder, log_name(false)).unwrap_err();
            assert!(message.contains("cannot write to its data folder"), "{message}");
        }
        std::fs::set_permissions(&locked, std::fs::Permissions::from_mode(0o700)).unwrap();
    }

    #[test]
    fn the_release_candidate_only_opens_its_own_folder() {
        use std::os::unix::fs::symlink;
        let dir = Folder::new("candidate");
        let real_data = dir.0.join("Job Applier/Data");
        std::fs::create_dir_all(&real_data).unwrap();
        std::fs::write(real_data.join("pikku.db"), "").unwrap();
        let opened = |pairs: &[(&str, &str)], folder: &str| {
            let data = dir.0.join(folder).join("Data");
            let found = resolve(&env(pairs), &dir.0.join("none"), &data).unwrap();
            confine(&found, &dir.0, "Job Applier RC").map(|()| found.data_dir)
        };
        let own = dir.0.join("Job Applier RC/Data");
        assert_eq!(opened(&[], "Job Applier RC"), Ok(own.clone()));
        assert!(opened(&[], "Job Applier").is_err());
        let real_path = real_data.to_str().unwrap();
        let both = [("JOB_APPLIER_ROOT", real_path), ("PIKKU_DATA_DIR", real_path)];
        assert!(opened(&both, "Job Applier RC").is_err());
        let database = real_data.join("pikku.db");
        let database = [("PIKKU_DATABASE_FILE", database.to_str().unwrap())];
        assert!(opened(&database, "Job Applier RC").is_err());
        // Links are followed first: one file, one folder in it, then the whole folder.
        std::fs::create_dir_all(&own).unwrap();
        for (link, to) in [
            (own.join("pikku.db"), real_data.join("pikku.db")),
            (own.join("local"), real_data.clone()),
        ] {
            symlink(to, &link).unwrap();
            assert!(opened(&[], "Job Applier RC").is_err());
            std::fs::remove_file(link).unwrap();
        }
        std::fs::remove_dir_all(own.parent().unwrap()).unwrap();
        symlink(dir.0.join("Job Applier"), own.parent().unwrap()).unwrap();
        assert!(opened(&[], "Job Applier RC").is_err());
    }

    #[test]
    fn secrets_are_made_once_and_only_the_owner_can_read_them() {
        use std::os::unix::fs::PermissionsExt;
        let dir = Folder::new("secrets");
        let first = secrets(&dir.0, &env(&[])).unwrap();
        assert_eq!(first, secrets(&dir.0, &env(&[])).unwrap());
        for (_, value) in &first {
            assert!(value.len() >= 32);
        }
        assert_ne!(first[0].1, first[1].1);
        let mode = std::fs::metadata(dir.0.join("secrets.json"))
            .unwrap()
            .permissions()
            .mode();
        assert_eq!(mode & 0o777, 0o600);
    }

    #[test]
    fn a_secret_in_the_environment_wins_and_a_damaged_file_is_not_replaced() {
        let dir = Folder::new("secrets-env");
        let given = secrets(&dir.0, &env(&[("BETTER_AUTH_SECRET", "from-environment")])).unwrap();
        assert!(given.contains(&("BETTER_AUTH_SECRET".into(), "from-environment".into())));
        std::fs::write(dir.0.join("secrets.json"), "damaged").unwrap();
        assert!(secrets(&dir.0, &env(&[])).is_err());
        assert_eq!(
            std::fs::read_to_string(dir.0.join("secrets.json")).unwrap(),
            "damaged"
        );
    }
}
