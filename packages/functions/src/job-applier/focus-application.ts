// Only the user-initiated local button invokes this. No navigation, page scripting or keystrokes.
// Pass the stored URL separately as data. No titles or other browser URLs leave the helper.
export const focusScript = `
function run(args) {
  const target = args[0]
  const marker = 'http://127.0.0.1:7104/app#job-applier-window'
  const matches = []
  const framework = 'AppKit'
  ObjC.import(framework)
  const running = ObjC.unwrap($.NSWorkspace.sharedWorkspace.runningApplications).map(a => ObjC.unwrap(a.bundleIdentifier))
  for (const name of ['com.brave.Browser', 'com.google.Chrome', 'com.microsoft.edgemac', 'com.apple.Safari', 'org.chromium.Chromium', 'com.vivaldi.Vivaldi']) {
    if (running.indexOf(name) === -1) continue
    try {
      const app = Application(name)
      if (!app.running()) continue
      for (const win of app.windows()) {
        const urls = win.tabs.url()
        const dedicated = urls.indexOf(marker) !== -1
        for (let i=0; i<urls.length; i++) {
          if (urls[i] === target) matches.push({app,win,i,dedicated,name})
        }
      }
      if (matches.some(m => m.dedicated)) break
    } catch (_) { continue }
  }
  const marked = matches.filter(m => m.dedicated)
  const choices = marked.length ? marked : matches
  if (choices.length !== 1) return false
  const {app,win,i,name} = choices[0]
  const windowId = win.id()
  if (win.tabs[i].url() !== target) return false
  if (name === 'com.apple.Safari') {
    win.currentTab = win.tabs[i]
    if (win.miniaturized()) win.miniaturized = false
  } else {
    win.activeTabIndex = i+1
    if (win.minimized()) win.minimized = false
  }
  win.index = 1
  app.activate()
  const front = app.windows[0]
  return front.id() === windowId &&
    (name === 'com.apple.Safari' ? front.currentTab.url() : front.activeTab.url()) === target
}
`
