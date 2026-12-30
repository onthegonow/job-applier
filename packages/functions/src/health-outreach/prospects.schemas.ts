import { z } from 'zod'

/**
 * The kinds of clinic in the Health track, each with its name. To add one, add it here and give the
 * page its label in `kindLabels` (`apps/app/src/lib/health.ts`).
 */
export const healthKinds = {
  preventive: 'Preventive health',
  medspa: 'Med spa',
  functional: 'Functional health',
  dermatology: 'Dermatology',
  weightloss: 'Medical weight loss',
} as const
export type HealthKind = keyof typeof healthKinds
export const HealthKind = z.enum(Object.keys(healthKinds) as [HealthKind, ...HealthKind[]])

export const Glp1Status = z.enum(['yes', 'likely', 'none'])
export const HomeopathyStatus = z.enum(['clear', 'hold', 'found', 'unchecked'])
export const ProspectState = z.enum(['found', 'kept', 'skipped', 'contacted', 'talking', 'closed'])
export type ProspectState = z.infer<typeof ProspectState>

/** What the person can do next in each state. The other way round, a step is taken back. */
export const nextStates: Record<ProspectState, readonly ProspectState[]> = {
  found: ['kept', 'skipped', 'contacted'],
  kept: ['skipped', 'contacted'],
  skipped: ['kept'],
  contacted: ['talking', 'closed', 'kept'],
  talking: ['closed', 'contacted'],
  closed: ['kept', 'contacted', 'talking'],
}

export const maxPeople = 2
export const maxText = 10_000

const text = z.string().max(4000).nullish()
/** One clinic as somebody found it. What is null, empty or left out is not known. */
export const FoundProspect = z.object({
  name: z.string().max(300),
  website: text,
  linkedin: text,
  kind: text.describe('One of: ' + Object.values(healthKinds).join(', ')),
  glp1: z
    .object({
      status: text.describe('yes, likely or no evidence'),
      evidence: text,
      url: text,
    })
    .nullish(),
  homeopathy: z
    .object({ status: text.describe('clear, hold, found or unchecked'), url: text })
    .nullish(),
  city: text,
  sites: z.union([z.number(), z.string().max(4000), z.array(z.string().max(300))]).nullish(),
  sign: z.object({ text, url: text, date: text }).nullish(),
  people: z
    .array(z.object({ name: z.string().max(300), role: text, linkedin: text, source: text }))
    .nullish(),
  businessEmail: text,
  address: text,
  jobs: z.array(z.object({ title: z.string().max(500), url: text, posted: text })).nullish(),
  why: text,
  concerns: text,
  draft: z.string().max(maxText).nullish(),
})
export type FoundProspect = z.infer<typeof FoundProspect>
export const AddHealthProspectsInput = z.object({
  checkedAt: z.string().max(100).nullish(),
  clinics: z.array(FoundProspect).max(500),
})
export const AddHealthProspectsOutput = z.object({
  added: z.number(),
  updated: z.number(),
  /** Those that were not saved, each with the reason. The others were. */
  refused: z.array(z.object({ name: z.string(), reason: z.string() })),
})

const fact = z.string().nullable()
export const HealthPerson = z.object({
  name: z.string(),
  role: fact,
  linkedin: fact,
  source: fact,
})
export const HealthJob = z.object({ title: z.string(), url: fact, posted: fact })
export const HealthProspect = z.object({
  domain: z.string(),
  website: z.string(),
  name: z.string(),
  linkedin: fact,
  kind: HealthKind.nullable(),
  city: fact,
  address: fact,
  businessEmail: fact,
  sites: fact,
  glp1: z.object({ status: Glp1Status.nullable(), evidence: fact, url: fact }),
  homeopathy: z.object({ status: HomeopathyStatus, url: fact }),
  sign: z.object({ text: fact, url: fact, date: fact }),
  people: z.array(HealthPerson),
  jobs: z.array(HealthJob),
  why: fact,
  concerns: fact,
  state: ProspectState,
  doNotContact: z.boolean(),
  notes: z.string(),
  draft: z.string(),
  contactedAt: z.number().nullable(),
  repliedAt: z.number().nullable(),
  checkedAt: fact,
  createdAt: z.number(),
  updatedAt: z.number(),
  /** The tracked company that this seems to be, and whether LinkedIn outreach has people there. */
  known: z.object({ company: z.string(), outreach: z.boolean() }).nullable(),
})
export type HealthProspect = z.infer<typeof HealthProspect>
export const ReadHealthProspectsInput = z.object({
  /** Only this one. Left out, all of them. */
  domain: z.string().max(300).optional(),
})
export const HealthProspects = z.object({ prospects: z.array(HealthProspect) })

export const HealthProspectKey = z.object({ domain: z.string().max(300) })
/** What the person changes. Whatever is left out stays. */
export const ChangeHealthProspectInput = HealthProspectKey.extend({
  state: ProspectState.optional(),
  doNotContact: z.boolean().optional(),
  notes: z.string().max(maxText).optional(),
  draft: z.string().max(maxText).optional(),
})
export const HealthProspectDeleted = z.object({ deleted: z.boolean() })
