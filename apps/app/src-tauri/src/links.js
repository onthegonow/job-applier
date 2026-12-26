// Added to the app window before the page's own scripts. tauri-plugin-shell
// cancels `_blank` clicks and calls a command this page may not use. It leaves
// any other new-window name alone, so the click then reaches the shell, which
// sends outside addresses to the browser (`window.rs`).
document.addEventListener(
  'click',
  (event) => {
    const link = event.target?.closest?.('a[href]')
    if (link?.target === '_blank') link.target = '_new'
  },
  true,
)
