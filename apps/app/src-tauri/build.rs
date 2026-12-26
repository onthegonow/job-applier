fn main() {
    // The bundled page is built by `bun run build:recovery` just before a release
    // build. A check or a test compiles without it.
    let page = std::path::Path::new("recovery/index.html");
    if !page.exists() {
        std::fs::create_dir_all("recovery").expect("the recovery folder");
        std::fs::write(page, "<!doctype html><meta charset=\"utf-8\"><p>Job Applier</p>")
            .expect("the stand-in page");
    }
    // Named here so that `capabilities/update.json` decides who may call them.
    let commands = tauri_build::AppManifest::new().commands(&[
        "update_state",
        "update_check",
        "update_install",
        "update_invite",
        "update_unsaved",
        "update_by_hand",
        "server_retry",
    ]);
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(commands))
        .expect("the app could not be prepared");
}
