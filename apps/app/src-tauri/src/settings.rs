//! Where the bundled server keeps its data, and what it is told at launch.

use std::collections::HashMap;
use std::io::{ErrorKind, Read, Write};
use std::os::unix::fs::OpenOptionsExt;
use std::path::{Path, PathBuf};

use serde_json::Value;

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
    pub database_file: Option<PathBuf>,
    pub root: PathBuf,
    pub preview: Option<String>,
    pub port: Option<u16>,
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

    let port = match given.get("JOB_APPLIER_PORT") {
        None => None,
        Some(text) => match text.parse::<u16>() {
            Ok(port) if port != 0 && port != 7104 => Some(port),
            _ => return Err(format!("JOB_APPLIER_PORT cannot be {text}.")),
        },
    };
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
    let data_dir = path("PIKKU_DATA_DIR", false)?.unwrap_or_else(|| default_dir.to_path_buf());
    Ok(Settings {
        root: path("JOB_APPLIER_ROOT", false)?.unwrap_or_else(|| data_dir.clone()),
        database_file: path("PIKKU_DATABASE_FILE", true)?,
        preview: given.get("JOB_APPLIER_PREVIEW").cloned(),
        port,
        data_dir,
    })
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
            Folder(path)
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
        assert_eq!(found.database_file, None);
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
        assert_eq!(found.database_file, Some(database));
        assert_eq!(found.preview, Some("1".into()));
        assert_eq!(found.port, Some(4567));
    }

    #[test]
    fn any_setting_in_the_environment_replaces_the_whole_file() {
        let dir = Folder::new("environment");
        let file = dir.launch(r#"{"JOB_APPLIER_PREVIEW":"from-file"}"#);
        let found = resolve(
            &env(&[("JOB_APPLIER_ROOT", dir.path())]),
            &file,
            Path::new("/default"),
        )
        .unwrap();
        assert_eq!(found.root, dir.0);
        assert_eq!(found.data_dir, Path::new("/default"));
        assert_eq!(found.preview, None);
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
