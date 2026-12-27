import { machine } from '../job-applier/storage.js'
import { assistantApps, type AssistantApp } from './adapters/apps.js'

export type Machine = {
  env: Record<string, string | undefined>
  home: string
  exists: (path: string) => boolean
}

let replacement: Machine | null = null
/** Lets a test decide what is installed. */
export function setMachineForTests(fake: Machine | null): void {
  replacement = fake
}

/** The home folder of the person who runs the app. */
export const homeFolder = () => thisMac().home

/**
 * Where an assistant's program is, or null. It looks at fixed places only, because a Mac app
 * starts with almost no PATH, and it starts nothing.
 *
 * Naming one program in an override replaces the whole search, so a test or a development
 * setup sees exactly what it named and never this Mac's own apps.
 */
export function programOf(app: AssistantApp): string | null {
  const { env, home, exists } = replacement ?? machine()
  if (assistantApps.some(({ override }) => env[override])) {
    const named = env[app.override]
    return named && exists(named) ? named : null
  }
  return app.paths.map((path) => path.replace(/^~/, home)).find((path) => exists(path)) ?? null
}

/** What settings of this Mac's assistants depend on, as a test may have replaced it. */
export const thisMac = () => replacement ?? machine()

export const isInstalled = (app: AssistantApp) => programOf(app) !== null

/** Every installed assistant, found without starting any of them. */
export const installedAssistants = () => assistantApps.filter(isInstalled)

export const assistantById = (id: string | null) => assistantApps.find((app) => app.id === id)
