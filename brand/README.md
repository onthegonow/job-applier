# Match, the Job Applier logo

Two sheets overlap, the résumé and the posting. The part they share is red.

| Color | Value     | Use                                     |
| ----- | --------- | --------------------------------------- |
| Ink   | `#0A0A0A` | Sheets and name on light                |
| White | `#FFFFFF` | Sheets and name on dark, app icon tile  |
| Red   | `#D93A17` | The overlap, and "needs you" in the app |

## Where things are

- `brand/svg`: the originals. Text is outlined, so no font is needed. Change these first.
- `brand/png`: ready to paste, with a 1200 × 630 card for shared links.
- `apps/app/src-tauri/icons`: `icon.icns` (16 to 1024 px), `icon.ico` and PNGs for Tauri. `tauri.macos.conf.json` lists the ones the Mac app uses.
- `apps/app/src-tauri/icons/tray`: the menu bar icon in four states, 18 px and `@2x`.
- `apps/app/src/components/Logo.tsx`: the logo and state icons inside the app.
- `apps/app/src/assets`: the browser tab icon and touch icon.

The 16 and 32 px icons have their own drawings, `app-icon-16.svg` and `app-icon-32.svg`. Do not scale the large one down. For Icon Composer, use `app-icon-foreground.svg` over `app-icon-square.svg` white.

## Menu bar

The images are macOS templates: black and transparent only. macOS makes them black or white to suit the bar. **`menu.rs` does not use them yet.** It still shows the color app icon. Replace the `default_window_icon` block with:

```rust
icon = icon
    .icon(tauri::include_image!("icons/tray/idle@2x.png"))
    .icon_as_template(true);
```

To show a state later, call `set_icon` with another image, then `set_icon_as_template(true)`.

| File      | State                       |
| --------- | --------------------------- |
| `idle`    | Nothing in progress         |
| `working` | A task is running or queued |
| `arrived` | A reply or update came in   |
| `needs`   | Waiting for the user        |
