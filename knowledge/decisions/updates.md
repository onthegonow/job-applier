---
type: decision
title: User-controlled app updates
resource: func:getAppUpdates
---

# User-controlled app updates

The Mac app replaces itself as a whole, so the window and the server can never be on different versions. Its Rust shell finds, checks and installs the update, because a release whose server cannot start must still be replaceable by the next one. The web pages only show the state and one “Quit and install” button.

Downloads happen automatically in the background, and a failed one is tried again at the next check. Nothing installs or restarts before the person clicks. No update is forced. A reminder can be deferred for a day while a newer version warrants a fresh notice.

Versions only move forward. A bad release is fixed by the next one, and there is no way back in the app. Existing data always carries over: a safety copy is made before each migration, for repair by hand.

An update never interrupts work. It pauses new work, waits for running steps, and asks the server to stop without forcing it. If that takes too long, the update is given up and not the work.

Downloads are open: any copy may ask for the newest version, and there are no invite codes (dropped on 27 December 2026 as more than the app needs for now). GitHub compiles, and only the owner's Mac holds the keys that sign. The signature check cannot be switched off in a released app.

Pause is one switch for work that runs by itself: the person's is stored, and the update's lapses by itself. Both stop schedules and workflow steps before they start, and never a step in progress. Something the person does by hand, such as a sheet sync they start, still runs.
