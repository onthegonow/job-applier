//! Where the app was opened from, and the room on its disk.

use std::ffi::CString;
use std::os::unix::ffi::OsStrExt;
use std::path::{Path, PathBuf};

/// Why this copy of the app cannot be replaced where it is.
#[derive(Debug, Clone, Copy, PartialEq, serde::Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum Place {
    /// Not inside a `.app`, as in a development run.
    NotAnApp,
    /// Opened from the disk image, or from a place macOS made read-only.
    MoveToApplications,
}

pub fn bundle(executable: &Path) -> Option<PathBuf> {
    executable
        .ancestors()
        .find(|folder| folder.extension().is_some_and(|end| end == "app"))
        .map(Path::to_path_buf)
}

pub fn refused(executable: &Path) -> Option<Place> {
    let Some(app) = bundle(executable) else {
        return Some(Place::NotAnApp);
    };
    // macOS runs a quarantined app that was never moved from a random read-only path.
    let relocated = app.iter().any(|part| part == "AppTranslocation");
    // The disk image. A folder that belongs to someone else is fine: macOS asks
    // for an administrator's password.
    if relocated || volume(&app).is_some_and(|volume| volume.read_only) {
        return Some(Place::MoveToApplications);
    }
    None
}

pub struct Volume {
    pub read_only: bool,
    pub free: u64,
}

pub fn volume(path: &Path) -> Option<Volume> {
    let path = CString::new(path.as_os_str().as_bytes()).ok()?;
    let mut found = std::mem::MaybeUninit::<libc::statvfs>::uninit();
    // SAFETY: `path` ends in a zero and `found` is only read once it was filled.
    let found = unsafe {
        if libc::statvfs(path.as_ptr(), found.as_mut_ptr()) != 0 {
            return None;
        }
        found.assume_init()
    };
    Some(Volume {
        read_only: found.f_flag & libc::ST_RDONLY != 0,
        #[allow(clippy::unnecessary_cast)]
        free: found.f_bavail as u64 * found.f_frsize as u64,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_an_app_in_a_place_that_can_change_is_updated() {
        let inside = |app: &Path| app.join("Contents/MacOS/job-applier");
        let folder = std::env::temp_dir().join(format!("job-applier-place-{}", std::process::id()));
        let app = folder.join("Job Applier.app");
        std::fs::create_dir_all(&app).unwrap();
        assert_eq!(refused(&inside(&app)), None);
        assert_eq!(bundle(&inside(&app)), Some(app));
        std::fs::remove_dir_all(&folder).unwrap();

        assert_eq!(
            refused(Path::new("/repo/target/debug/job-applier")),
            Some(Place::NotAnApp)
        );
        let moved = "/private/var/folders/xy/T/AppTranslocation/1234/d/Job Applier.app";
        assert_eq!(
            refused(&inside(Path::new(moved))),
            Some(Place::MoveToApplications)
        );
    }

    #[test]
    fn the_room_on_a_disk_is_known_and_a_missing_path_is_not_guessed() {
        let here = volume(&std::env::temp_dir()).unwrap();
        assert!(!here.read_only && here.free > 0);
        assert!(volume(Path::new("/nowhere/at/all")).is_none());
    }
}
