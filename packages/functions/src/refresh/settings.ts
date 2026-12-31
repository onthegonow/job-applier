import { join } from 'node:path'
import { z } from 'zod'
import { jobApplierPaths, readJson } from '../job-applier/storage.js'
import { saveLocal } from '../providers/task-access.js'

const settingsFile = () => join(jobApplierPaths().local, 'inbox-settings.json')
const Hours = z.number().positive().finite().default(6)

/** What is read for replies, and how often. Email runs by itself once a mailbox is set. */
export const settings = () =>
  z
    .object({
      mailbox: z.string().email().optional(),
      enabled: z.boolean().default(true),
      scanIntervalHours: Hours,
      linkedinEnabled: z.boolean().default(true),
      linkedinIntervalHours: Hours,
    })
    .parse(readJson(settingsFile(), {}))
type Settings = ReturnType<typeof settings>

/** The file stays the person's own, with its other keys. */
export function saveSettings(change: Partial<Omit<Settings, 'mailbox'>> & { mailbox?: string }) {
  const { mailbox, ...rest } = {
    ...readJson<Record<string, unknown>>(settingsFile(), {}),
    ...change,
  }
  saveLocal(settingsFile(), mailbox ? { ...rest, mailbox } : rest)
  return settings()
}
