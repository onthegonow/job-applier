import { randomBytes, timingSafeEqual } from 'node:crypto'
import { join } from 'node:path'
import {
  assistantTools,
  digest,
  jobApplierPaths,
  listFolder,
  localIntakeUrl,
  pathExists,
  previewCopy,
  readJson,
  readPrivate,
  removePrivate,
  writeJson,
  writePrivate,
} from '../job-applier/storage.js'
import { previewMode } from '../lib/preview.js'
import { liveFiles, pluginVersion } from './adapters/plugin-files.js'
import { installedAssistants } from './detect.js'

type Access = {
  url: string
  token: string
  /** The browser task that is out, or else all browser work, runs in the app's own browser, so the plugin's guard keeps workers out of any other. */
  ownBrowser?: boolean
  /** The code that open chats load: a folder in `live`, and the SHA-256 of each file in it. */
  plugin?: { folder: string; files: Record<string, string> }
}

export const accessFile = () => join(jobApplierPaths().local, 'assistant-access.json')

/** What the running app last shared, or null when it never ran here. */
export const sharedAccess = () => readJson<Access | null>(accessFile(), null)

/**
 * Publishes the plugins' code of this version, and says where it is. Null in a copy built without
 * it, or when a checkout has moved on to another version since this server started.
 *
 * Ordinary files on purpose, because the assistants' own programs load them. They are named in one
 * write of the access file, once they are all there, so nobody is sent to an unfinished folder.
 */
function publishedCode(): Access['plugin'] | null {
  const { files } = assistantTools(liveFiles, new URL('../../../../', import.meta.url))
  if (!files?.['job-applier.mjs'].includes(`version: '${pluginVersion}'`)) return null
  const digests = Object.fromEntries(
    Object.entries(files).map(([name, text]) => [name, digest(text)]),
  )
  const folder = `${pluginVersion}-${digest(JSON.stringify(digests)).slice(0, 12)}`
  for (const [name, text] of Object.entries(files)) {
    const file = join(liveFolder(), folder, name)
    if (!pathExists(file) || readPrivate(file).toString() !== text) writePrivate(file, text)
  }
  return { folder, files: digests }
}
const liveFolder = () => join(jobApplierPaths().local, 'assistant-plugin/live')

/**
 * Where an assistant's tools find this server, and the token they must present. The file is
 * readable by this user only. The token stays the same when the address changes.
 *
 * An ordinary file on purpose: a separate program reads it, and Pikku's content service
 * cannot limit a file to one user.
 */
export function assistantAccess(): Access {
  const url = localIntakeUrl('/api')
  const current = sharedAccess()
  const plugin = publishedCode() ?? current?.plugin
  if (current?.url === url && current.plugin?.folder === plugin?.folder) return current
  const access = {
    ...current,
    url,
    token: current?.token ?? randomBytes(32).toString('base64url'),
    ...(plugin && { plugin }),
  }
  saveLocal(accessFile(), access)
  // Chats hold what they loaded in memory, so the older folders have no use.
  for (const old of listFolder(liveFolder()))
    if (old !== plugin?.folder) removePrivate(join(liveFolder(), old))
  return access
}

/** Tells the plugin's guard which browser the workers may use. */
export function shareBrowserChoice(ownBrowser: boolean) {
  if ((sharedAccess()?.ownBrowser ?? false) !== ownBrowser)
    saveLocal(accessFile(), { ...assistantAccess(), ownBrowser })
}

/**
 * Lets every installed assistant find this server. Called when the server starts, because its port
 * is new each time, and when setup is read, because an assistant may have been installed since.
 */
export function shareAccess(): void {
  if (!previewMode() && installedAssistants().length) assistantAccess()
}

/** Saves one of the app's small local files whole, readable by this user only. */
export function saveLocal(file: string, value: unknown): void {
  writeJson(file, value)
}

export function allowsAssistant(authorization: string | null | undefined): boolean {
  const current = previewCopy() ? null : sharedAccess()
  if (!current || !authorization) return false
  // Digests have one length, which the comparison needs.
  return timingSafeEqual(
    Buffer.from(digest(authorization)),
    Buffer.from(digest('Bearer ' + current.token)),
  )
}
