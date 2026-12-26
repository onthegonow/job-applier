// What the live check needs, under names that are not one vendor's.
export { closeWorker } from '../../job-applier/codex-client.js'
export { openCodex as openAppServer } from '../../job-applier/storage.js'

/** Points the app-server at another home, so it reads none of the person's files. */
export const homeVariables = (home: string) => ({ HOME: home, CODEX_HOME: home })
