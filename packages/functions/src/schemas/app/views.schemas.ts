import { z } from 'zod'
import { Json } from '../../lib/json.js'

const tables = [
  'opportunities',
  'job-boards',
  'clinics',
  'requirements',
  'requirement-lines:resume',
  'requirement-lines:letter',
  'requirement-lines:message',
  'library',
  'evidence',
] as const
export type TableName = (typeof tables)[number]

/**
 * Every choice about how something is shown. A name stands for a view and never for a job, so a
 * choice holds wherever that view appears. What belongs to one job's content is not in this list.
 */
export const ViewName = z.enum([
  'resume:shown',
  'resume:posting-side',
  'resume:lines-open',
  'resume:lines-scope',
  'resume:comments',
  'resume:pdf',
  'letter:shown',
  'letter:posting-side',
  'letter:lines-open',
  'letter:lines-scope',
  'letter:comments',
  'letter:pdf',
  'message:lines-scope',
  'pdf:zoom',
  'requirements:open',
  'submitted:requirements',
  'suggestions:polish',
  'generation:critical',
  'forms:evidence',
  'forms:library',
  'forms:advanced',
  'forms:history',
  'outreach:approved',
  'company:side',
  'company:side-beside',
  'tracker:track',
  'tracker:group-by',
  'tracker:group',
  'tracker:minimum',
  'stats:role',
  'stats:market',
  'clinics:filter',
  'clinics:find',
  'interviews:show',
  'settings:open',
  'activity:working',
  'activity:done',
  'activity:remarks',
  ...tables.map((name) => `table:${name}` as const),
])
export type ViewName = z.infer<typeof ViewName>

/** The saved choices by name. The page that owns a view checks its value before it uses it. */
export const SavedViews = z.object({ views: z.record(z.string(), Json) })
export const SaveViewInput = z.object({ name: ViewName, value: Json })
export const ViewSaved = z.object({ saved: z.literal(true) })
