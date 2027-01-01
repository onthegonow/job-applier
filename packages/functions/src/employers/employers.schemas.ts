import { z } from 'zod'
import { CompanyId } from '../job-applier/company.schemas.js'
import { StartedTextTask, WaitedTextTask } from '../schemas/assistant/text-task.schemas.js'

/** Who the company on a posting only posted it for. Jobs of an employer itself have none. */
export const PostedFor = z.object({
  /** A name, or a few words for a client without one, such as "an AI lab". Null: nothing is known. */
  client: z.string().nullable(),
  named: z.boolean(),
  /** What the posting says of it, word for word. None for what the person said. */
  quote: z.string().optional(),
  byPerson: z.boolean(),
  /** What is known of a client with a name. */
  clientId: CompanyId.optional(),
})
export type PostedFor = z.infer<typeof PostedFor>

export const WhoHiresInput = z
  .object({
    jobId: z.string().regex(/^\d{1,24}$/),
    /** The company on the posting itself, a client with a name, or one without. */
    hires: z.enum(['company', 'named', 'unnamed']),
    /** Its name, or with `unnamed` a few words for it, such as "an AI lab". */
    client: z.string().trim().max(120).optional(),
  })
  .refine(({ hires, client }) => hires !== 'named' || !!client, {
    message: 'Give the name of the client.',
    path: ['client'],
  })
export const WhoHiresSaved = z.object({ postedFor: PostedFor.nullable() })

export const ReadingInput = z.object({})
export const JobsToRead = z.object({ jobIds: z.array(z.string()) })
export const AskWhoHires = JobsToRead.extend({ provider: z.string() })
export const WhoHiresAsked = z.object({ task: WaitedTextTask })
export const WhoHiresAnswered = JobsToRead.extend({ task: StartedTextTask })
export const WhoHiresRead = z.object({ read: z.number() })
