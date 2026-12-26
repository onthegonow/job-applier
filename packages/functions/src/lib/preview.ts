import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { LockedError } from '#pikku/error'

export const previewRefusal =
  'This is a preview copy. Sending, form filling and syncing are turned off.'

// scripts/preview-data.ts leaves this file in every copy. The copy then stays a
// preview even when the app is opened without the flag, for example from Finder.
export const previewMarker = 'job-applier-preview.json'

export function previewMode(env: NodeJS.ProcessEnv = process.env): boolean {
  if (!/^(?:|0|false)$/i.test(env.JOB_APPLIER_PREVIEW?.trim() ?? '')) return true
  const database = env.PIKKU_DATABASE_FILE
  return [env.JOB_APPLIER_ROOT, env.PIKKU_DATA_DIR, database && dirname(database)].some(
    // Pikku loads this file with stand-ins for Node, whose answers are not booleans.
    (folder) => !!folder && existsSync(join(folder, previewMarker)) === true,
  )
}

// A 4xx error keeps its message on the way to the app.
export const previewError = () => new LockedError(previewRefusal)

export function refuseInPreview(): void {
  if (previewMode()) throw previewError()
}
