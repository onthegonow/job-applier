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
// Unfinished runs from before the update carry no jobId.
export const OutreachTicket = z.object({
  mode: z.enum(['find', 'send', 'recover']),
  jobId: JobId.optional(),
})
// Step inputs stay in Pikku's history, so they name leads and never hold message text.
export const OutreachRun = z.object({ runId: z.string() })
export const OutreachReady = z.object({ ready: z.boolean() })
export const OutreachMessage = z.object({ jobId: JobId, id: z.string(), revision: z.string() })
export const OutreachChosen = z.object({ messages: z.array(OutreachMessage) })
export const OutreachMessages = OutreachRun.extend(OutreachChosen.shape)
export const OutreachSend = OutreachRun.extend(OutreachMessage.shape)
export const OutreachSent = z.object({ state: OutreachLead.shape.state })
export const OutreachSearch = OutreachRun.extend({
  jobId: JobId,
  search: z.enum(['find', 'monitor']),
})
export const OutreachSearched = z.object({ checked: z.boolean() })
export const OutreachDue = z.object({ jobIds: z.array(JobId) })
export const OutreachFailure = OutreachRun.extend({ reason: z.string() })
export const OutreachResult = z.object({ processed: z.boolean() })
