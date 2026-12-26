import { z } from 'zod'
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
export const CompanyProfile = CompanyFacts.extend({
  companyId: CompanyId,
  name: z.string(),
  website: z.string().optional(),
  researchedAt: z.string().optional(),
  pending: z.boolean(),
})
export const ResearchTicket = CompanyInput.extend({ idempotencyKey: CompanyId })
export const CompanyReading = ResearchTicket.extend({ facts: CompanyFacts, available: z.boolean() })
export const CompanyResult = z.object({ saved: z.boolean() })
export const ResearchStarted = z.object({ started: z.boolean() })
export const IndexInput = z.object({})
export const IndexResult = z.object({ pending: z.array(ResearchTicket) })
export const ReconcileResult = z.object({ processed: z.number() })
