//! Before the server serves: a safety copy when there is something to migrate, then
//! the migration. This runs at every start, so an app that was replaced by hand is
//! protected in the same way as one that updated itself. Data that a newer version has
//! migrated is left as it is: this version does not know its tables.

use std::collections::HashSet;
use std::io::Write;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::process::{Command, Output};

/// The server's exit code when another server holds the data folder (`config.ts`).
pub const DATA_FOLDER_IN_USE: i32 = 75;
const KEPT: usize = 2;

#[derive(Debug, PartialEq)]
pub enum Failure {
    InUse,
    /// A newer version has used the data.
    Newer,
    /// The safety copy could not be made, so nothing was migrated.
    Copy,
    Migration,
}

/// `server` gives the bundled server's command, ready but for its arguments, and
/// `migrations` is the folder of this version's own.
pub fn prepare(
    server: impl Fn() -> Result<Command, String>,
    data_dir: &Path,
    migrations: &Path,
    version: &str,
    log: &mut impl Write,
) -> Result<(), Failure> {
    let mut run = |args: &[&std::ffi::OsStr], failure: Failure| -> Result<Output, Failure> {
        let output = server().and_then(|mut command| {
            command
                .args(args)
                .output()
                .map_err(|error| error.to_string())
        });
        let output = match output {
            Ok(output) => output,
            Err(error) => {
                let _ = writeln!(log, "{error}");
                return Err(failure);
            }
        };
        let _ = log.write_all(&output.stdout);
        let _ = log.write_all(&output.stderr);
        match output.status.code() {
            Some(0) => Ok(output),
            Some(DATA_FOLDER_IN_USE) => Err(Failure::InUse),
            _ => Err(failure),
        }
    };

    let status = run(&["db".as_ref(), "status".as_ref()], Failure::Migration)?;
    let status = String::from_utf8_lossy(&status.stdout);
    let applied = applied(&status);
    if applied.iter().any(|name| !migrations.join(name).exists()) {
        return Err(Failure::Newer);
    }
    match counts(&status) {
        // Without every name, `db migrate` decides: it also refuses what it does not know.
        Some((count, 0)) if applied.len() == count as usize => return Ok(()),
        // A new database has nothing to copy.
        Some((0, _)) => {}
        // An answer in a form this app does not know gets a copy too.
        found => {
            let applied = found.map_or("unknown".into(), |(applied, _)| applied.to_string());
            let folder = data_dir.join("backups");
            let copy = folder.join(format!("before-{version}-{applied}.db"));
            let part = folder.join("before.part");
            let failed = |_| Failure::Copy;
            std::fs::create_dir_all(&folder).map_err(failed)?;
            std::fs::set_permissions(&folder, PermissionsExt::from_mode(0o700)).map_err(failed)?;
            clear(&part);
            run(&["backup".as_ref(), part.as_os_str()], Failure::Copy)?;
            std::fs::set_permissions(&part, PermissionsExt::from_mode(0o600)).map_err(failed)?;
            std::fs::File::open(&part)
                .and_then(|file| file.sync_all())
                .map_err(failed)?;
            std::fs::rename(&part, &copy).map_err(failed)?;
        }
    }
    // Never `--allow-destructive`: Pikku then refuses a migration that drops data.
    run(&["db".as_ref(), "migrate".as_ref()], Failure::Migration)?;
    // Only now: after a failure, the oldest copy may be the only one from before any change.
    keep_newest(&data_dir.join("backups"));
    Ok(())
}

/// Reads `applied  0012-mail.sql  2027-01-01 12:00:00`, one line for each.
fn applied(status: &str) -> HashSet<&str> {
    let names = status.lines().filter_map(|line| line.trim().strip_prefix("applied  "));
    names.filter_map(|line| line.split("  ").next()).collect()
}

/// Reads `12 applied, 3 pending.`
fn counts(status: &str) -> Option<(u32, u32)> {
    status.lines().find_map(|line| {
        let (applied, rest) = line.split_once(" applied, ")?;
        let pending = rest.split_once(" pending")?.0;
        Some((
            applied.rsplit(' ').next()?.parse().ok()?,
            pending.parse().ok()?,
        ))
    })
}

fn clear(file: &Path) {
    let _ = std::fs::remove_file(file);
}

fn keep_newest(folder: &Path) {
    let Ok(entries) = std::fs::read_dir(folder) else {
        return;
    };
    let mut copies: Vec<(std::time::SystemTime, PathBuf)> = entries
        .flatten()
        .filter(|entry| {
            let name = entry.file_name();
            let name = name.to_string_lossy();
            name.starts_with("before-") && name.ends_with(".db")
        })
        .filter_map(|entry| Some((entry.metadata().ok()?.modified().ok()?, entry.path())))
        .collect();
    copies.sort();
    copies.reverse();
    for (_, old) in copies.iter().skip(KEPT) {
        clear(old);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn file(number: u32) -> String {
        format!("{number:04}-made-up.sql")
    }
    /// What `db status` prints of a version that has 28 migrations.
    fn status(applied: u32) -> String {
        let line = |number| format!("applied  {}  2027-01-01 12:00:00\n", file(number));
        let names: String = (1..=applied).map(line).collect();
        format!("{names}{applied} applied, {} pending.\n", 28u32.saturating_sub(applied))
    }

    struct Data(PathBuf);
    impl Data {
        /// A stand-in server: a script that logs its arguments and reads its answers
        /// from files beside it.
        fn new(name: &str, status: &str) -> Self {
            let path = std::env::temp_dir()
                .join(format!("job-applier-prepare-{name}-{}", std::process::id()));
            let _ = std::fs::remove_dir_all(&path);
            std::fs::create_dir_all(&path).unwrap();
            std::fs::write(path.join("pikku.db"), "the person's data").unwrap();
            std::fs::write(path.join("status"), status).unwrap();
            // This version has 28.
            std::fs::create_dir(path.join("migrations")).unwrap();
            for number in 1..=28 {
                std::fs::write(path.join("migrations").join(file(number)), "").unwrap();
            }
            std::fs::write(
                path.join("server.sh"),
                r#"cd "$(dirname "$0")"
echo "$1 $2" | sed 's# .*/# #' >> calls
case "$1 $2" in
  "db status") cat status ;;
  "db migrate") exit "$(cat migrate 2>/dev/null || echo 0)" ;;
  backup*) [ -e full ] && { printf half > "$2"; exit 1; }; cp pikku.db "$2" ;;
esac
"#,
            )
            .unwrap();
            Data(path)
        }
        fn put(&self, name: &str, text: &str) {
            std::fs::write(self.0.join(name), text).unwrap();
        }
        fn prepare(&self, version: &str) -> Result<(), Failure> {
            let script = self.0.join("server.sh");
            let server = || {
                let mut command = Command::new("/bin/sh");
                command.arg(&script);
                Ok(command)
            };
            prepare(server, &self.0, &self.0.join("migrations"), version, &mut Vec::new())
        }
        fn calls(&self) -> String {
            let calls = std::fs::read_to_string(self.0.join("calls")).unwrap();
            clear(&self.0.join("calls"));
            calls.trim().replace('\n', ", ")
        }
        fn copies(&self) -> Vec<String> {
            let mut names: Vec<_> = std::fs::read_dir(self.0.join("backups"))
                .map(|entries| {
                    entries
                        .map(|entry| entry.unwrap().file_name().into_string().unwrap())
                        .collect()
                })
                .unwrap_or_default();
            names.sort();
            names
        }
    }
    impl Drop for Data {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn a_copy_is_made_before_a_migration_and_only_then() {
        let data = Data::new("order", &status(28));
        data.prepare("1.0.0").unwrap();
        assert_eq!(data.calls(), "db status");
        data.put("status", &status(0));
        data.prepare("1.0.0").unwrap();
        assert_eq!(data.calls(), "db status, db migrate");
        assert!(data.copies().is_empty());

        data.put("status", &status(27));
        data.prepare("1.0.0").unwrap();
        assert_eq!(data.calls(), "db status, backup before.part, db migrate");
        let copy = data.0.join("backups/before-1.0.0-27.db");
        assert_eq!(std::fs::read_to_string(&copy).unwrap(), "the person's data");
        assert_eq!(
            std::fs::metadata(&copy).unwrap().permissions().mode() & 0o777,
            0o600
        );
    }

    #[test]
    fn data_of_a_newer_version_is_refused_and_left_as_it_is() {
        let data = Data::new("newer", &status(29));
        assert_eq!(data.prepare("1.0.0"), Err(Failure::Newer));
        // As many as this version has, but one of them is another.
        data.put("status", &status(28).replace(&file(28), "0028-other.sql"));
        assert_eq!(data.prepare("1.0.0"), Err(Failure::Newer));
        // One is missing here too, which alone would be migrated.
        data.put("status", &status(27).replace(&file(3), "0029-later.sql"));
        assert_eq!(data.prepare("1.0.0"), Err(Failure::Newer));
        assert_eq!(data.calls(), "db status, db status, db status");
        assert!(data.copies().is_empty());
        let kept = std::fs::read_to_string(data.0.join("pikku.db")).unwrap();
        assert_eq!(kept, "the person's data");
        // Names that cannot be read are never taken for data of this version.
        data.put("status", "28 applied, 0 pending.");
        data.prepare("1.0.0").unwrap();
        assert_eq!(data.calls(), "db status, backup before.part, db migrate");
    }

    #[test]
    fn a_status_that_cannot_be_read_still_gets_a_copy() {
        let data = Data::new("unknown", "All sorts of news.");
        data.prepare("1.0.0").unwrap();
        assert_eq!(data.calls(), "db status, backup before.part, db migrate");
        assert_eq!(data.copies(), ["before-1.0.0-unknown.db"]);
    }

    #[test]
    fn without_a_whole_copy_nothing_is_migrated() {
        let data = Data::new("full", &status(27));
        data.put("full", "");
        assert_eq!(data.prepare("1.0.0"), Err(Failure::Copy));
        assert_eq!(data.calls(), "db status, backup before.part");
        // Half a copy never looks like a copy, and the next try starts over.
        assert_eq!(data.copies(), ["before.part"]);
        clear(&data.0.join("full"));
        data.prepare("1.0.0").unwrap();
        assert_eq!(data.copies(), ["before-1.0.0-27.db"]);
    }

    #[test]
    fn a_failed_migration_keeps_the_copy_and_can_be_tried_again() {
        let data = Data::new("failed", &status(27));
        data.put("migrate", "1");
        assert_eq!(data.prepare("1.0.0"), Err(Failure::Migration));
        assert_eq!(data.prepare("1.0.0"), Err(Failure::Migration));
        assert_eq!(data.copies(), ["before-1.0.0-27.db"]);
        data.put("migrate", "75");
        assert_eq!(data.prepare("1.0.0"), Err(Failure::InUse));
    }

    #[test]
    fn the_untouched_copy_stays_until_a_migration_succeeds() {
        let data = Data::new("half", &status(26));
        data.put("migrate", "1");
        assert_eq!(data.prepare("1.0.0"), Err(Failure::Migration));
        // The first of the two was applied before the second failed.
        data.put("status", &status(27));
        for version in ["1.0.0", "1.0.1"] {
            assert_eq!(data.prepare(version), Err(Failure::Migration));
        }
        assert_eq!(
            data.copies(),
            ["before-1.0.0-26.db", "before-1.0.0-27.db", "before-1.0.1-27.db"]
        );
        data.put("migrate", "0");
        data.prepare("1.0.1").unwrap();
        assert_eq!(data.copies().len(), 2);
    }

    #[test]
    fn the_last_two_copies_are_kept_and_nothing_else_is_removed() {
        let data = Data::new("kept", &status(27));
        std::fs::create_dir(data.0.join("backups")).unwrap();
        data.put("backups/mine.db", "");
        for version in ["1.0.0", "1.1.0", "1.2.0"] {
            data.prepare(version).unwrap();
            std::thread::sleep(std::time::Duration::from_millis(20));
        }
        assert_eq!(
            data.copies(),
            ["before-1.1.0-27.db", "before-1.2.0-27.db", "mine.db"]
        );
    }
}
