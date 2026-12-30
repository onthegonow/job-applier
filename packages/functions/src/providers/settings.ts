import { join } from 'node:path'
import { z } from 'zod'
import { ConflictError } from '#pikku/error'
import {
  jobApplierPaths,
  pathExists,
  readJson,
  readPrivate,
  writePrivate,
} from '../job-applier/storage.js'
import { assumedApp, type AssistantApp } from './adapters/apps.js'
import { previewError, previewMode } from '../lib/preview.js'
import { assistantById, installedAssistants, isInstalled } from './detect.js'
import { saveLocal } from './task-access.js'

// The person's own settings, which they may open and edit. Unknown keys are kept.
const Settings = z.looseObject({
  provider: z.string().optional(),
  /** Assistants for which the person did not want a main thread. */
  withoutThread: z.array(z.string()).optional(),
  /** Whether the assistant may use the app's harmless tools without a question. Left out, not answered. */
  unasked: z.boolean().optional(),
})
type Settings = z.infer<typeof Settings>

const settingsFile = () => join(jobApplierPaths().local, 'settings.json')

/** The saved settings, or null when the file is there but cannot be understood. */
export function readSettings(): Settings | null {
  try {
    const { data } = Settings.safeParse(readJson<unknown>(settingsFile(), {}))
    if (!data) return null
    // An assistant this version does not know is not a choice it can honour.
    return data.provider === undefined || assistantById(data.provider) ? data : null
  } catch {
    return null
  }
}

function change(values: Partial<Settings>) {
  const saved = readSettings()
  const file = settingsFile()
  // Keep what could not be read, so nothing the person wrote is lost.
  if (!saved && pathExists(file)) writePrivate(file + '.unreadable', readPrivate(file))
  saveLocal(file, { ...saved, ...values })
}

export function chooseAssistant(id: string) {
  const app = assistantById(id)
  if (!app) throw new ConflictError('This assistant is not known.')
  if (!isInstalled(app))
    throw new ConflictError(`The ${app.name} app is not installed. Install it, then try again.`)
  change({ provider: app.id })
}

export function declineThread(id: string) {
  const { withoutThread = [] } = readSettings() ?? {}
  change({ withoutThread: [...new Set([...withoutThread, id])] })
}

export const setUnasked = (unasked: boolean) => change({ unasked })
/** Only while the assistant in use is the one whose step in setup shows this choice. */
export const runsUnasked = () => !!activeAssistant()?.hook && readSettings()?.unasked === true

/**
 * The assistant that new work goes to: the person's choice, or the only one installed until
 * they choose. Null means ask. It never stands in for a choice that stopped working.
 */
export function activeAssistant(): AssistantApp | null {
  const settings = readSettings()
  if (!settings) return null
  if (settings.provider) return assistantById(settings.provider) ?? null
  const installed = installedAssistants()
  return installed.length === 1 ? installed[0] : null
}

/** Whom to ask before the person chose: the assumed one, when it is installed. */
export const assumedAssistant = () =>
  (activeAssistant() ?? (isInstalled(assumedApp) ? assumedApp : null))?.id ?? null

/** Why no work can start now, for a person to read, or null. */
export function textRefusal(): string | null {
  const app = activeAssistant()
  if (!app) return 'Choose an assistant in Settings first.'
  return isInstalled(app)
    ? null
    : `The ${app.name} app is not installed. Install it or choose another assistant in Settings.`
}

/** Mail, LinkedIn and form filling run on every assistant that text work runs on. */
export const automationRefusal = textRefusal

export function requireText(): void {
  // A preview copy starts nothing, whichever assistant is chosen.
  if (previewMode()) throw previewError()
  const refusal = textRefusal()
  if (refusal) throw new ConflictError(refusal)
}

export const requireAutomation = requireText
