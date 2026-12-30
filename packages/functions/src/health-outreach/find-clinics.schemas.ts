import { z } from 'zod'
import { StartedTextTask } from '../schemas/assistant/text-task.schemas.js'
import { Glp1Status, HealthKind, HomeopathyStatus } from './prospects.schemas.js'

export const clinicLimits = { clinics: 10, most: 25, pitch: 3000 }
const city = z.string().trim().min(2).max(200)
const limit = z.number().int().min(1).max(clinicLimits.most)
const pitch = z.string().trim().max(clinicLimits.pitch)

export const StartClinicSearchInput = z.object({
  city: city.describe('One city with its country, such as "Berlin, Germany".'),
  kinds: z
    .array(HealthKind)
    .min(1)
    .optional()
    .describe('The kinds of clinic to look for. Every kind when left out.'),
  limit: limit.optional().describe('The most clinics to check. 10 when left out.'),
  pitch: pitch
    .optional()
    .describe(
      'What the person offers, in their own words. With it, a message is drafted for each clinic whose draft is empty. Never make one up.',
    ),
})
export const ReadClinicSearchInput = z.object({})

/** What ends the whole search until the person acts. */
export const ClinicStop = z.enum(['browser', 'assistant'])
export type ClinicStop = z.infer<typeof ClinicStop>
/** What ends only the reading of LinkedIn. The clinics' own websites are still read. */
export const LinkedInStop = z.enum(['sign_in', 'limit', 'assistant'])
/** Why a clinic was not saved. */
export const SkipReason = z.enum(['unreadable', 'other_city', 'not_a_clinic', 'closed'])

export const FindClinicsInput = z.object({
  city,
  kinds: z.array(HealthKind),
  limit,
  pitch: z.string(),
  /** The run that was cut off and that this one goes on from. */
  after: z.string().optional(),
})
export const FindClinicsResult = z.object({
  outcome: z.enum(['done', 'needs_person']),
  stop: ClinicStop.nullable(),
})

export const ClinicSearch = z.object({
  runId: z.string(),
  state: z.enum(['running', 'done', 'needs_person', 'failed']),
  /** It waits for other work in the one browser, or for Pause to end. */
  waiting: z.boolean(),
  startedAt: z.number(),
  endedAt: z.number().nullable(),
  ...FindClinicsInput.pick({ city: true, kinds: true, limit: true, pitch: true }).shape,
  /** The clinic that is checked now. Null while it still looks for clinics. */
  current: z.string().nullable(),
  /** Different clinics in the search results, and how many of them were in the list already. */
  found: z.number().int(),
  alreadyListed: z.number().int(),
  toCheck: z.number().int(),
  checked: z.number().int(),
  added: z.array(
    z.object({
      domain: z.string(),
      name: z.string(),
      glp1: Glp1Status.nullable(),
      homeopathy: HomeopathyStatus,
      contact: z.boolean(),
      drafted: z.boolean(),
    }),
  ),
  skipped: z.array(z.object({ name: z.string(), reason: SkipReason })),
  /** The kinds whose search results could not be read. */
  unread: z.array(HealthKind),
  stop: ClinicStop.nullable(),
  linkedin: LinkedInStop.nullable(),
  /** The outcome so far in plain words. */
  summary: z.string(),
})
export type ClinicSearch = z.infer<typeof ClinicSearch>
/** Null when no search ever ran. */
export const ClinicSearchView = z.object({ run: ClinicSearch.nullable() })
export const ClinicSearchStarted = z.object({
  /** False when a search was running already. That one is returned. */
  started: z.boolean(),
  run: ClinicSearch,
})

// The steps. Their results stay in the run history, so they hold names of clinics and flags, and
// never a person, an address or a text from a page.

const run = { runId: z.string() }
export const Candidate = z.object({
  domain: z.string(),
  name: z.string(),
  website: z.string(),
  kind: HealthKind,
  /** The search results already speak of GLP-1, so it is checked before the others. */
  glp1: z.boolean(),
})
export type Candidate = z.infer<typeof Candidate>
export const PlanClinicsInput = z.object({ ...run, kinds: z.array(HealthKind) })
export const ClinicPlan = z.object({ kinds: z.array(HealthKind) })
export const AskClinicsInput = z.discriminatedUnion('about', [
  z.object({ about: z.literal('list'), ...run, city, kind: HealthKind }),
  z.object({ about: z.literal('website'), ...run, city, clinic: Candidate }),
  z.object({ about: z.literal('linkedin'), ...run, city, clinic: Candidate }),
  z.object({ about: z.literal('draft'), ...run, clinic: Candidate, pitch: z.string() }),
])
export const TakeListInput = z.object({ kind: HealthKind, task: StartedTextTask })
export const TakenList = z.object({
  clinics: z.array(Candidate.extend({ listed: z.boolean() })),
  read: z.boolean(),
  stop: ClinicStop.nullable(),
})
export const ChooseClinicsInput = z.object({ ...run, limit })
export const ChosenClinics = z.object({ clinics: z.array(Candidate) })
export const SaveClinicInput = z.object({ clinic: Candidate, task: StartedTextTask })
export const SavedClinic = z.object({
  saved: z.boolean(),
  glp1: Glp1Status.nullable(),
  homeopathy: HomeopathyStatus,
  contact: z.boolean(),
  /** It may be proposed, so a message may be drafted. */
  proposed: z.boolean(),
  /** It may be proposed, and its website links to no contact on LinkedIn. */
  askLinkedIn: z.boolean(),
  reason: SkipReason.nullable(),
  stop: ClinicStop.nullable(),
})
export const SavedContact = z.object({ contact: z.boolean(), stop: LinkedInStop.nullable() })
export const SavedDraft = z.object({ drafted: z.boolean() })
export const DraftInput = SaveClinicInput.extend({ pitch: z.string() })
export const SettleClinicsInput = z.object({ ...run, stop: ClinicStop.nullable() })
export const ClinicsSettled = z.object({ added: z.number().int() })
