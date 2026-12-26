import { existsSync, lstatSync, realpathSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { LockedError } from '#pikku/error'

export const previewRefusal =
  'This is a preview copy. Sending, form filling and syncing are turned off.'

// scripts/preview-data.ts leaves this file in every copy. The copy then stays a
// preview even when the app is opened without the flag, for example from Finder.
export const previewMarker = 'job-applier-preview.json'

// Every file a host may open as its database: the packaged server's, then `pikku dev`'s.
function databaseFiles(env: NodeJS.ProcessEnv): string[] {
  const packaged = env.PIKKU_DATABASE_FILE
  const folder = env.PIKKU_DATA_DIR
  const dev = env.JOB_APPLIER_RUNTIME_DB
  return [packaged, folder && join(folder, 'pikku.db'), dev].filter((file) => !!file) as string[]
}

/** The real path, also for a file that is not there yet. A link that leads nowhere throws. */
function realPath(path: string): string {
  if (lstatSync(path, { throwIfNoEntry: false })) return realpathSync(path)
  const parent = dirname(path)
  return parent === path ? path : join(realPath(parent), basename(path))
}

export function previewMode(env: NodeJS.ProcessEnv = process.env): boolean {
  if (!/^(?:|0|false)$/i.test(env.JOB_APPLIER_PREVIEW?.trim() ?? '')) return true
  const files = databaseFiles(env)
  const folders = [env.JOB_APPLIER_ROOT, env.PIKKU_DATA_DIR, ...files.map((file) => dirname(file))]
  for (const file of files) if (existsSync(file) === true) folders.push(dirname(realpathSync(file)))
  return folders.some(
    // Pikku loads this file with stand-ins for Node, whose answers are not booleans.
    (folder) => !!folder && existsSync(join(folder, previewMarker)) === true,
  )
}

const mixed =
  'Preview stopped. JOB_APPLIER_ROOT and the database must both be in one preview copy made by preview:data. Use every setting in its preview.env file.'

/** Stops a preview that would use any live folder. Links are followed first. */
export function assertWholeCopy(env: NodeJS.ProcessEnv = process.env): void {
  const inside = (path: string, folder: string) => {
    const rel = relative(folder, realPath(resolve(path)))
    return !isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep)
  }
  let whole = false
  try {
    const files = databaseFiles(env)
    const root = env.JOB_APPLIER_ROOT && realpathSync(env.JOB_APPLIER_ROOT)
    if (root && files.length && existsSync(join(root, previewMarker))) {
      const used = [...files]
      if (env.PIKKU_DATA_DIR) used.push(env.PIKKU_DATA_DIR)
      // Without its setting, `pikku dev` opens this file in the current folder.
      const dev = '.pikku-runtime/dev.db'
      if (!env.JOB_APPLIER_RUNTIME_DB && existsSync(dev)) used.push(dev)
      for (const name of ['local', 'outputs/opportunity-scout', 'outputs/job-applier'])
        used.push(join(root, name))
      whole = used.every((path) => inside(path, root))
    }
  } catch {
    // A path that cannot be followed is not known to be in the copy.
  }
  if (!whole) throw new Error(mixed)
}

// A 4xx error keeps its message on the way to the app.
export const previewError = () => new LockedError(previewRefusal)

export function refuseInPreview(): void {
  if (previewMode()) throw previewError()
}
