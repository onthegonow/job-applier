// A tracker as it looks after some weeks of use, with all its areas filled. The counts, lengths,
// statuses and odd cases follow a real one; the people, employers and texts are made up. It is
// built once for each version of these files and then only copied, so it loads in milliseconds.
//
// To add to it: put the rows and the assistant's canned answers in the area's file under `areas/`,
// export what tests name, and call its seed below. Use invented names and `.example` addresses
// only: scripts/pikku-native.test.ts refuses anything else.
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { seedApplications } from './areas/applications.js'
import { seedAssistant } from './areas/assistant.js'
import { seedForms } from './areas/forms.js'
import { seedInterviews } from './areas/interviews.js'
import { seedMail } from './areas/mail.js'
import { seedOutreach } from './areas/outreach.js'
import { seedPeers } from './areas/peers.js'
import {
  applyMigrations,
  keptDatabase,
  migrations,
  openDatabase,
  scratchFile,
} from './synthetic.js'

const areas = join(import.meta.dirname, 'areas')
const sources = [
  import.meta.filename,
  ...readdirSync(areas)
    .sort()
    .map((name) => join(areas, name)),
]

async function build(file: string) {
  await applyMigrations(file, migrations)
  const db = openDatabase(file)
  await seedApplications(db)
  for (const seed of [seedForms, seedMail, seedInterviews, seedOutreach, seedAssistant, seedPeers])
    await seed(db)
  await db.destroy()
}

/** Writes the filled tracker to this file. */
export const filledDatabase = (file: string) =>
  keptDatabase(
    file,
    sources.map((source) => readFileSync(source)),
    build,
  )

/** The filled tracker, for one test. */
export async function workspace(t: { after(done: () => Promise<void>): void }) {
  const file = scratchFile('.db')
  await filledDatabase(file)
  const db = openDatabase(file)
  t.after(() => db.destroy())
  return db
}
