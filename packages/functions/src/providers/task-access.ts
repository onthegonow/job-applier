import { randomBytes, timingSafeEqual } from 'node:crypto'
import { join } from 'node:path'
import {
  digest,
  jobApplierPaths,
  localIntakeUrl,
  previewCopy,
  readJson,
  writeJson,
} from '../job-applier/storage.js'
import { previewMode } from '../lib/preview.js'
import { installedAssistants } from './detect.js'

type Access = {
  url: string
  token: string
  /** Browser work runs in the app's own browser, so the plugin's guard keeps workers out of any other. */
  ownBrowser?: boolean
}

export const accessFile = () => join(jobApplierPaths().local, 'assistant-access.json')

/** What the running app last shared, or null when it never ran here. */
export const sharedAccess = () => readJson<Access | null>(accessFile(), null)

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
  if (current?.url === url) return current
  const access = {
    ...current,
    url,
    token: current?.token ?? randomBytes(32).toString('base64url'),
  }
  saveLocal(accessFile(), access)
  return access
}

/** Tells the plugin's guard which browser the workers may use. */
export const shareBrowserChoice = (ownBrowser: boolean) =>
  saveLocal(accessFile(), { ...assistantAccess(), ownBrowser })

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
