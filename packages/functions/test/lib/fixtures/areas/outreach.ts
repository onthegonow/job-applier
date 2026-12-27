// Outreach: one board with five people, all still drafts. Two are connected already, some share
// contacts, and one name is not written in Latin letters only.
import type { Kysely } from 'kysely'
import type { DB } from '#job-db/schema.gen.js'
import { addLead, saveBoard } from '../../../../src/job-applier/outreach.js'
import { jobIds, start } from './applications.js'

export const account = 'https://www.linkedin.com/in/synthetic-me/'
export const person = (name: string) => `https://www.linkedin.com/in/${name}/`
export const lead = (name: string, state = 'draft') => ({
  id: person(name),
  name,
  role: 'Recruiter',
  mutuals: null as number | null,
  connection: 'connected',
  text: 'Hello ' + name,
  state,
  revision: crypto.randomUUID() as string,
})
const message =
  'I saw the synthetic role on your team and would like to hear how you plan the year. '

export const people = [
  'robin-sample',
  'sam-placeholder',
  'zoe-test',
  'li-example',
  'kim-nobody',
].map((name, i) => ({
  ...lead(name),
  name: i === 2 ? 'Zoë Test-Ångström' : name.replace('-', ' '),
  role: ['Head of Talent Acquisition', 'Director of Product, Tools'][i % 2],
  connection: i < 2 ? 'connected' : 'none',
  mutuals: i % 3,
  text: message.repeat(3),
  revision: `00000000-0000-4000-8000-0000000001${10 + i}`,
}))
export async function seedOutreach(db: Kysely<DB>) {
  const board = { account, checkedAt: start, attemptedAt: start, leads: [] }
  await saveBoard(db, jobIds.outreach, board)
  for (const [i, each] of people.entries())
    await addLead(db, jobIds.outreach, i, each as Parameters<typeof addLead>[3])
}
