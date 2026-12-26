import { z } from 'zod'
import { JobId } from '../functions/applications/application-cli.schemas.js'
export const invitationLimit = 300
export const OutreachInput = z.object({
  jobId: JobId,
  action: z.enum(['read', 'find', 'edit', 'approve', 'cancel', 'photo']),
  id: z.string().optional(),
  revision: z.string().optional(),
  text: z.string().max(6000).optional(),
})
export const OutreachLead = z.object({
  id: z.string(),
  name: z.string(),
  role: z.string(),
  mailUpdate: z.string().optional(),
  mutuals: z.number().nullable(),
  mutualProfiles: z
    .array(z.object({ id: z.string(), name: z.string(), photo: z.string().optional() }))
    .optional(),
  connection: z.enum(['connected', 'none', 'pending']),
  state: z.enum(['draft', 'queued', 'sending', 'sent', 'replied', 'uncertain', 'blocked']),
  revision: z.string(),
  text: z.string(),
  reply: z.string().optional(),
  replyDetectedAt: z.number().optional(),
  photo: z.string().optional(),
  context: z.string().optional(),
  sentAtApproximate: z.boolean().optional(),
  sentAt: z.number().optional(),
  thread: z.string().optional(),
  duplicate: z.boolean().optional(),
  invite: z.boolean().optional(),
  verifiedRevision: z.string().optional(),
})
export const OutreachView = z.object({
  leads: z.array(OutreachLead),
  busy: z.boolean(),
  invitationLimit: z.number(),
  deadline: z.number(),
  checked: z.number().optional(),
  error: z.string().optional(),
})
export const OutreachTicket = z.object({ mode: z.enum(['find', 'send', 'recover']) })
export const OutreachResult = z.object({ processed: z.boolean() })
