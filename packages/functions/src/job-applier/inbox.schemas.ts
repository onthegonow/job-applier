import { z } from 'zod'
export const MailKind = z.enum([
  'receipt',
  'rejection',
  'interview',
  'offer',
  'recruiter',
  'invitation',
  'accepted',
  'message',
])
export const MailEvent = z.object({
  messageId: z.string().regex(/^[a-f0-9]{10,32}$/i),
  threadId: z.string().regex(/^[a-f0-9]{10,32}$/i),
  receivedAt: z.string().datetime({ offset: true }),
  kind: MailKind,
  summary: z.string().trim().min(1).max(280),
  company: z.string().max(180).optional(),
  role: z.string().max(250).optional(),
  reference: z.string().max(150).optional(),
  review: z.boolean().optional(),
  person: z.string().max(150).optional(),
  profile: z
    .string()
    .regex(/^https:\/\/(www\.)?linkedin\.com\/in\/[\w%.-]+\/?$/i)
    .optional(),
})
export const MailScan = z.object({
  mailbox: z.string().email(),
  complete: z.literal(true),
  events: z.array(MailEvent).max(200),
})
export const InboxTrigger = z.object({ manual: z.boolean() })
export const ScanWindow = z.object({
  id: z.string(),
  mailbox: z.string(),
  start: z.number(),
  end: z.number(),
})
export const InboxBatch = ScanWindow.extend({
  events: z.array(MailEvent),
  error: z.string().optional(),
})
export const AttributedBatch = InboxBatch.extend({
  events: z.array(MailEvent.extend({ jobId: z.string().optional(), lead: z.string().optional() })),
})
export const InboxResult = z.object({ added: z.number() })
export const FeedInput = z.object({
  session: z.string().regex(/^[a-zA-Z0-9_-]{1,96}$/),
  ack: z.number().int().nonnegative().optional(),
  check: z.boolean().optional(),
})
export const FeedView = z.object({
  configured: z.boolean(),
  enabled: z.boolean(),
  busy: z.boolean(),
  lastCheck: z.number(),
  error: z.string().nullable(),
  events: z.array(
    z.object({
      sequence: z.number(),
      jobId: z.string().nullable(),
      kind: z.string(),
      summary: z.string(),
      occurredAt: z.number(),
      url: z.string().nullable(),
    }),
  ),
})
