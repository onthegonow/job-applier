// How the plugin finds and calls Job Applier on this Mac.
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

const { JOB_APPLIER_ROOT, CLAUDE_PLUGIN_OPTION_DATA_FOLDER } = process.env
const local = join(
  JOB_APPLIER_ROOT ||
    CLAUDE_PLUGIN_OPTION_DATA_FOLDER ||
    join(homedir(), 'Library/Application Support/Job Applier/Data'),
  'local',
)
export const localFile = (...parts) => join(local, ...parts)

/** Where the guard says which of the plugin's agents is about to claim a task. */
export const guardFile = (taskId) =>
  localFile('assistant', 'guard-' + createHash('sha256').update(taskId).digest('hex'))

/** The thread chosen in Job Applier, or undefined. */
export function chosenThread() {
  try {
    return JSON.parse(readFileSync(localFile('lead', 'binding.json'), 'utf8')).thread
  } catch {
    return undefined
  }
}

/** Throws when the server cannot be reached or refuses. No error holds the token or a body. */
export async function call(path, body, timeoutMs = 30_000) {
  // Read every time: the address changes when the app restarts on another port.
  const { url, token } = JSON.parse(readFileSync(localFile('assistant-access.json'), 'utf8'))
  if (!/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?(\/api)?$/.test(url))
    throw new Error('Expected a local address')
  const response = await fetch(`${url}/assistant/tasks/${path}`, {
    method: 'POST',
    headers: {
      Origin: new URL(url).origin,
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(body),
    redirect: 'error',
    signal: AbortSignal.timeout(timeoutMs),
  })
  if (!response.ok) throw new Error(`Refused with ${response.status}`, { cause: 'refused' })
  return response.json()
}
