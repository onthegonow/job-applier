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

type Access = { url: string; token: string }

export const accessFile = () => join(jobApplierPaths().local, 'assistant-access.json')

/**
 * Where an assistant's tools find this server, and the token they must present. The file is
 * readable by this user only. The token stays the same when the address changes.
 *
 * An ordinary file on purpose: a separate program reads it, and Pikku's content service
 * cannot limit a file to one user.
 */
export function assistantAccess(): Access {
  const url = localIntakeUrl('/api')
  const current = readJson<Access | null>(accessFile(), null)
  if (current?.url === url) return current
  const access = { url, token: current?.token ?? randomBytes(32).toString('base64url') }
  saveLocal(accessFile(), access)
  return access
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
  const current = previewCopy() ? null : readJson<Access | null>(accessFile(), null)
  if (!current || !authorization) return false
  // Digests have one length, which the comparison needs.
  return timingSafeEqual(
    Buffer.from(digest(authorization)),
    Buffer.from(digest('Bearer ' + current.token)),
  )
}

/** The heartbeat name of a main thread that the desktop plugin wakes, so it has no schedule. */
export const pluginWake = 'desktop-plugin'

/**
 * The main thread chosen with `bun run lead bind`, if the given kind of assistant can wake it.
 * The plugin's waiter reads the same file.
 */
export function chosenThread(wokenBy: 'heartbeat' | 'plugin'): string | null {
  const file = join(jobApplierPaths().local, 'lead', 'binding.json')
  const binding = readJson<{ thread: string; automation?: string } | null>(file, null)
  if (!binding) return null
  const { thread, automation } = binding
  // Bindings from before the plugin's own name do not say.
  if (automation === undefined) return thread
  return (automation === pluginWake) === (wokenBy === 'plugin') ? thread : null
}
