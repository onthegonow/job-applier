//! The person's invite code. It is kept in the Keychain, sent only to the update
//! server, and never given back to a page.

use tauri::AppHandle;

/// What `bun run invite:add` makes.
pub fn valid(code: &str) -> bool {
    (20..=64).contains(&code.len()) && code.bytes().all(|b| b.is_ascii_alphanumeric())
}

/// Lets the end-to-end test run without a Keychain prompt. See `update::is_test`.
fn given(app: &AppHandle) -> Option<String> {
    crate::update::is_test(app)
        .then(|| std::env::var("JOB_APPLIER_UPDATETEST_INVITE").ok())
        .flatten()
}

pub fn read(app: &AppHandle) -> Option<String> {
    given(app)
        .or_else(|| store::read(&app.config().identifier))
        .filter(|code| valid(code))
}

pub fn save(app: &AppHandle, code: &str) -> Result<(), String> {
    store::save(&app.config().identifier, code)
}

#[cfg(target_os = "macos")]
mod store {
    use security_framework::passwords::{get_generic_password, set_generic_password};

    const ACCOUNT: &str = "invite";

    pub fn read(service: &str) -> Option<String> {
        String::from_utf8(get_generic_password(service, ACCOUNT).ok()?).ok()
    }

    pub fn save(service: &str, code: &str) -> Result<(), String> {
        set_generic_password(service, ACCOUNT, code.as_bytes()).map_err(|error| error.to_string())
    }
}

#[cfg(not(target_os = "macos"))]
mod store {
    pub fn read(_service: &str) -> Option<String> {
        None
    }

    pub fn save(_service: &str, _code: &str) -> Result<(), String> {
        Err("There is no Keychain here.".into())
    }
}

#[cfg(test)]
mod tests {
    use super::valid;

    #[test]
    fn only_a_code_that_is_safe_in_a_header_and_a_link_is_used() {
        assert!(valid("k7q2m9x4b8n3v6c1z5t0"));
        for code in [
            "",
            "short",
            "has spaces in the middle",
            "k7q2m9x4b8n3v6c1z5t0\r\nX: 1",
            "k7q2m9x4b8/../../install",
        ] {
            assert!(!valid(code), "{code}");
        }
        assert!(!valid(&"a".repeat(65)));
    }
}
