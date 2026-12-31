// Outreach: one board with five people, all still drafts. Two are connected already, some share
// contacts, and one name is not written in Latin letters only.
import type { Kysely } from 'kysely'
import { z } from 'zod'
import type { DB } from '#job-db/schema.gen.js'
import { addLead, saveBoard } from '../../../../src/job-applier/outreach.js'
import type { StepCall } from '../../../../src/providers/task-steps.js'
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

/** What a search brings back: somebody who is not connected yet. */
export const newcomer = {
  id: person('noor-invented'),
  name: 'Noor Invented',
  role: 'Product Director',
  mutuals: 1,
  connection: 'none',
  text: 'Hello Noor, I applied for the synthetic role on your team and would like to connect.',
}

/** What LinkedIn shows later: the person wrote to somebody by hand, and got an answer. */
export const byHand = { text: 'Hello Zoë, I wrote this myself.', reply: 'Good to hear from you.' }
export const linkedInNow = () => ({
  account,
  people: [
    {
      ...{ id: people[2].id, address: people[2].id, connection: 'connected', reply: byHand.reply },
      sent: { text: byHand.text, at: new Date().toISOString(), exact: true, by: 'message' },
    },
    { id: people[3].id, address: people[3].id, connection: 'connected' },
  ],
})

export const moments = ['opened', 'claimed', 'verified', 'sent'] as const
export type Moment = (typeof moments)[number]
const Reply = z.object({ text: z.string().optional(), sendAllowed: z.boolean().optional() })

/** What a careful worker does with one message. `pause` is called as each moment is reached. */
export async function send(
  prompt: string,
  step: (call: StepCall) => Promise<unknown>,
  sends: string[],
  pause: (at: Moment) => Promise<void> = async () => {},
) {
  const [target] = JSON.parse(prompt.slice(prompt.lastIndexOf('Targets ') + 8))
  const { revision, id: profile } = target
  const [relationship, entry, surface, sent] =
    target.connection === 'none'
      ? ['second', 'more-connect', 'invitation-note', 'pending-invitation']
      : ['first', 'first-degree-chat', 'direct-chat', 'sent-chat']
  const call = async (action: string, more: object) =>
    Reply.parse(
      await step({
        name: 'outreach_checkpoint',
        input: { revision, profile, account: target.account, entry, relationship, action, ...more },
      }),
    )
  await pause('opened')
  const { text } = await call('claim', { surface })
  if (!text) return
  await pause('claimed')
  const seen = await call('verify', { surface, observedText: text })
  if (!seen.sendAllowed) return
  await pause('verified')
  sends.push(profile + ' ' + text)
  await pause('sent')
  await call('sent', { surface: sent })
}
