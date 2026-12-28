import { z } from 'zod'
import { StartedTextTask } from '../functions/assistant/text-task.schemas.js'
import { StudyKey } from './peer-study.schemas.js'

// What the steps of `studyRolePeers` pass on. It is kept in the run history, so it never holds a
// profile, a name or a link.

/** The browser tasks of a study, in order. Fifteen people are five batches of three. */
export const PeerPart = z.enum([
  'people',
  'profiles 1',
  'profiles 2',
  'profiles 3',
  'profiles 4',
  'profiles 5',
  'own profile',
])
export const PeerPlan = z.object({ parts: z.array(PeerPart) })
export type PeerPart = z.infer<typeof PeerPart>
/** What only the person can put right: LinkedIn's sign-in, its limit, or their assistant. */
export const PeerProblem = z.enum(['sign_in', 'limit', 'assistant'])
export type PeerProblem = z.infer<typeof PeerProblem>

export const PeerRun = StudyKey.extend({ runId: z.string() })
export const PeerWork = PeerRun.extend({ part: PeerPart })
export const PeerTaskStarted = z.object({
  /** False when the study was deleted. */
  going: z.boolean(),
  /** Null when there is nothing to ask for this part. */
  task: StartedTextTask.nullable(),
})
export const PeerTaskAnswer = StudyKey.extend({ part: PeerPart, task: StartedTextTask })
export const PeerTaskSaved = z.object({
  /** False when nothing more may be asked. */
  going: z.boolean(),
  problem: PeerProblem.nullable(),
})
export const PeerBrowserLeft = z.object({
  /** At least three people were read. */
  enough: z.boolean(),
})
