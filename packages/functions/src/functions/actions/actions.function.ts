import { pikkuSessionlessFunc } from '#pikku/function'
import { actionItems } from '../../job-applier/action-items.js'
import {
  ActionList,
  ActionsInput,
  MailSettings,
  MailSettingsInput,
  MarkSeenInput,
  MarkSeenOutput,
  ReadNewsInput,
  ReadNewsOutput,
  RefreshIntervals,
  RefreshIntervalsInput,
} from '../../job-applier/action-items.schemas.js'
import { readBinding } from '../../job-applier/lead-feed.js'
import { isPaused } from '../../job-applier/pause.js'
import { markSeen, readNews } from '../../job-applier/thread-news.js'
import { ReadRemarksInput, ReadRemarksOutput } from '../../schemas/assistant/tasks.schemas.js'
import { refuseInPreview } from '../../lib/preview.js'
import { readRemarks } from '../../providers/remarks.js'
import { saveSettings, settings } from '../../refresh/settings.js'

export const readActionItems = pikkuSessionlessFunc({
  mcp: true,
  description:
    'List what waits for the person, most urgent first, with the work that is running and what finished in the last day. Each item says what it is in `text`, for which job in `title` and `company`, and sometimes what to do in `reason`. Ask the person the question in `ask`, and after a yes do what `how` says, with them. Records when each waiting item was first seen and when it left.',
  auth: false,
  input: ActionsInput,
  output: ActionList,
  func: async ({ kysely, catalogSheets, workflowService, workflowRunService, logger }) =>
    actionItems({ kysely, catalogSheets, workflowService, workflowRunService, logger }),
})

// Not for a main thread: a page can influence these words, so no assistant gets them back.
export const readAssistantRemarks = pikkuSessionlessFunc({
  description: 'List what assistants noticed beside their answers in the last week, newest first.',
  auth: false,
  readonly: true,
  input: ReadRemarksInput,
  output: ReadRemarksOutput,
  func: async ({ kysely }) => ({ remarks: await readRemarks(kysely) }),
})

export const readThreadNews = pikkuSessionlessFunc({
  mcp: true,
  description:
    'For the main thread, when it was woken: what the person should hear now, in `text`, with a question for each item and in `how` what to do after a yes. Follow `rules`. What it returns counts as told and is not given again. Null when there is nothing new.',
  auth: false,
  input: ReadNewsInput,
  output: ReadNewsOutput,
  func: async ({ kysely, catalogSheets, workflowService, workflowRunService, logger }) => {
    const main = await readBinding(kysely)
    const services = { kysely, catalogSheets, workflowService, workflowRunService, logger }
    return { news: main && (await readNews(services, main.thread)) }
  },
})

export const markResultsSeen = pikkuSessionlessFunc({
  mcp: true,
  description:
    'Take a finished search for jobs or clinics off the list of what waits for the person, once they looked at what it found. Give the `key` of the item. Any other item stays.',
  auth: false,
  input: MarkSeenInput,
  output: MarkSeenOutput,
  func: async ({ kysely }, { key }) => ({ seen: await markSeen(kysely, key) }),
})

export const mailSettings = pikkuSessionlessFunc({
  description:
    'Read or change which mailbox email checks read, and read whether they run by themselves.',
  auth: false,
  input: MailSettingsInput,
  output: MailSettings,
  func: async (_services, { mailbox: address }) => {
    if (address !== undefined) refuseInPreview()
    const { mailbox, enabled } =
      address === undefined ? settings() : saveSettings({ mailbox: address })
    return { mailbox: mailbox ?? null, enabled }
  },
})

export const refreshIntervals = pikkuSessionlessFunc({
  mcp: true,
  description:
    'Read or change how often email and LinkedIn are checked for replies, in hours: 1, 3, 6, 12 or 24, and 0 for off. Give only what changes. A check that a change makes due starts at once.',
  auth: false,
  input: RefreshIntervalsInput,
  output: RefreshIntervals,
  func: async ({ kysely, logger }, { email, linkedin }, { rpc }) => {
    const now = settings()
    const view = (saved: typeof now) => ({
      email: saved.enabled ? saved.scanIntervalHours : 0,
      linkedin: saved.linkedinEnabled ? saved.linkedinIntervalHours : 0,
    })
    if (email === undefined && linkedin === undefined) return view(now)
    refuseInPreview()
    const saved = saveSettings({
      ...(email !== undefined && {
        enabled: email > 0,
        scanIntervalHours: email || now.scanIntervalHours,
      }),
      ...(linkedin !== undefined && {
        linkedinEnabled: linkedin > 0,
        linkedinIntervalHours: linkedin || now.linkedinIntervalHours,
      }),
    })
    // The schedules' own functions: they start a check only when it is due, and never a second one.
    const later = (error: unknown) =>
      logger.warn('The schedule will start this check.', error as Error)
    if ((email || linkedin) && !(await isPaused({ kysely }))) {
      if (email) await rpc.invoke('pollInbox').catch(later)
      if (linkedin) await rpc.invoke('runOutreachBatch', { mode: 'recover' }).catch(later)
    }
    return view(saved)
  },
})
