---
type: decision
title: User-controlled app updates
resource: func:getAppUpdates
---

# User-controlled app updates

A running application can contain unsaved edits. Check for stable releases in the background when the editor opens and daily thereafter. Never install or restart the app automatically. A reminder can be deferred for a day while a different, newer version warrants a fresh notice.

The release repository is private. Use the local GitHub CLI session and keep credentials out of the browser. When no authenticated session, network or published release is available, leave the editor usable and offer a link to the private releases page. During an upgrade, keep the data directories separate from the replaceable package.
