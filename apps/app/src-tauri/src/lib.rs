// Written once by `pikku app native init` — this file is yours to edit, and
// pikku will not touch it again. The plugins in `frontends.<name>.native` are
// initialised in pikku.rs, which pikku rewrites; keep the `pikku::plugins` call.
//
// The webview points at the sidecar's own HTTP origin rather than at
// `tauri://localhost`, so cookies are first-party and there is no CORS. The
// sidecar is the application; this shell only supervises it: `server` runs it,
// `window` shows it, `menu` is the menu-bar icon, `notify` interrupts the person
// and `update` replaces the app.

// A sidecar shell is a desktop program by construction, and saying so here is
// the difference between an answer and a linker error: `bun build --compile`
// emits no iOS or Android binary to ship, and iOS does not permit spawning a
// bundled executable even if it did.
#[cfg(mobile)]
compile_error!(
    "This app runs a bundled pikku server as a sidecar, which iOS and Android do not permit. Drop native.bundleServer from the frontend's config to bundle only the UI, or set native.url to open a deployed server."
);

mod attach;
#[cfg(debug_assertions)]
mod drive;
mod host;
mod location;
mod menu;
mod notify;
mod pikku;
mod prepare;
mod server;
mod settings;
mod update;
mod window;

use tauri::{AppHandle, Manager, RunEvent};
use tauri_plugin_shell::process::Command;
use tauri_plugin_shell::ShellExt;

/// The bundled server. `pikku app native check` looks for this call here.
fn sidecar(app: &AppHandle) -> Result<Command, tauri_plugin_shell::Error> {
    app.shell().sidecar("pikku-server")
}

/// Debug builds only: the tests run the app with no window and without it
/// taking the focus. A release build ignores the variable.
fn no_window() -> bool {
    cfg!(debug_assertions) && std::env::var_os("JOB_APPLIER_TEST_NO_WINDOW").is_some()
}

pub fn run() {
    // A second launch must never spawn a second sidecar: that would be two
    // SQLite writers on one file. Focus what is already running instead. An app
    // told by its environment to use other data is a separate one, and the
    // server's lock on the data folder still keeps out a second writer.
    let mut builder =
        tauri::Builder::default().activate_ignoring_other_apps(
            window::test_position().is_none() && !window::hidden(),
        );
    if !settings::in_environment() {
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| {
            window::show(app);
        }));
    }

    #[cfg_attr(not(target_os = "macos"), allow(unused_mut))]
    let mut app = pikku::plugins(builder)
        .plugin(tauri_plugin_updater::Builder::new().build())
        .invoke_handler(tauri::generate_handler![
            update::update_state,
            update::update_check,
            update::update_install,
            update::update_unsaved,
            update::update_by_hand,
            update::server_retry,
        ])
        .setup(|app| {
            app.manage(window::Shell::default());
            app.manage(update::Updates::default());
            menu::add(app)?;
            server::start(app.handle().clone());
            attach::watch(app.handle().clone());
            update::watch(app.handle().clone());
            notify::watch(app.handle().clone());
            #[cfg(debug_assertions)]
            drive::listen(app.handle());
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while running the app");
    #[cfg(target_os = "macos")]
    if no_window() || window::hidden() {
        app.set_activation_policy(tauri::ActivationPolicy::Prohibited);
    }
    app.run(|app, event| match event {
            // Closing the window leaves the menu-bar icon and the server.
            RunEvent::ExitRequested {
                code: None, api, ..
            } => {
                if !window::closing_quits(app) {
                    api.prevent_exit();
                }
            }
            #[cfg(target_os = "macos")]
            RunEvent::Reopen { .. } => window::show(app),
            RunEvent::Exit => server::stop(app),
            _ => {}
        });
}
