import { z } from 'zod'
import { StartedTextTask, WaitedTextTask } from '../schemas/assistant/text-task.schemas.js'
export const CompanyId = z.string().regex(/^[a-f0-9]{64}$/)
export const CompanyInput = z.object({ companyId: CompanyId })
export const CompanySources = z.object({
  website: z.string().url().startsWith('https://'),
  financingUrl: z.string().url().startsWith('https://').optional(),
  employees: z.string().max(80).optional(),
  employeesUrl: z.string().url().startsWith('https://').optional(),
})
export const CompanyFacts = z.object({
  name: z.string().max(200).optional(),
  industry: z.string().optional(),
  summary: z.string().max(560).optional(),
  product: z.string().optional(),
  financing: z.string().optional(),
  financingUrl: z.string().optional(),
  employees: z.string().optional(),
  employeesUrl: z.string().optional(),
})
/** Whether the facts were fetched. `failed` is a lookup that ended without any. */
export const CompanyLookup = z.enum(['none', 'pending', 'failed', 'done'])
export type CompanyLookup = z.infer<typeof CompanyLookup>
export const CompanyProfile = CompanyFacts.extend({
  companyId: CompanyId,
  name: z.string(),
  website: z.string().optional(),
  researchedAt: z.string().optional(),
  lookup: CompanyLookup,
  /** A lookup is under way, also one that reads the website of a known company again. */
  pending: z.boolean(),
})
export const ResearchTicket = CompanyInput.extend({
  idempotencyKey: CompanyId,
  /** The person waits for it, so a website that does not answer ends it at once. */
  asked: z.boolean().optional(),
})
/** A company, or the clinic of the Health tab that this domain names. */
export const LookUpCompanyInput = z.union([
  /** `again` reads the website once more although its facts are there. */
  CompanyInput.extend({ again: z.boolean().optional() }),
  z.object({ domain: z.string().max(300) }),
])
export const LookUpCompanyOutput = CompanyInput.extend({ lookup: CompanyLookup })
/** The question for a company’s website. No task when its website is known. */
export const WebsiteAsked = z.object({ task: WaitedTextTask.nullable() })
export const WebsiteAnswered = ResearchTicket.extend({ task: StartedTextTask })
export const WebsiteFound = z.object({ found: z.boolean() })
export const CompanyReading = ResearchTicket.extend({ facts: CompanyFacts, available: z.boolean() })
export const CompanyResult = z.object({ saved: z.boolean() })
export const ResearchStarted = z.object({ started: z.boolean() })
export const IndexInput = z.object({})
export const IndexResult = z.object({ pending: z.array(ResearchTicket) })
export const ReconcileResult = z.object({ processed: z.number() })
