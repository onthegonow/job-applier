// What the live check needs, under names that are not one vendor's.
export { closeWorker } from '../../job-applier/codex-client.js'
export { openCodex as openAppServer } from '../../job-applier/storage.js'
export { serversOff, withoutOurTools } from './codex-servers.js'
import { browserHalf } from './codex-browser.js'

const none = async () => {}
/** The thread settings of a browser turn, and the servers it keeps. */
export const browserThread = (root: string) =>
  browserHalf(root, { sends: false, fields: false, tools: [], allow: none, call: none })

/** Points the app-server at another home, so it reads none of the person's files. */
export const homeVariables = (home: string) => ({ HOME: home, CODEX_HOME: home })
