import { pikkuSessionlessFunc } from '#pikku/function'
import { actionItems } from '../../job-applier/action-items.js'
import {
  ActionList,
  ActionsInput,
  MailSettings,
  MailSettingsInput,
} from '../../job-applier/action-items.schemas.js'
import { saveMailSettings, settings } from '../../job-applier/inbox.js'
import { refuseInPreview } from '../../lib/preview.js'

export const readActionItems = pikkuSessionlessFunc({
  mcp: true,
  description:
    'List what waits for the person, most urgent first, with the work that is running and what finished in the last day. Each item says what it is in `text`, for which job in `title` and `company`, and sometimes what to do in `reason`. Records when each waiting item was first seen and when it left.',
  auth: false,
  input: ActionsInput,
  output: ActionList,
  func: async ({ kysely, catalogSheets, workflowService, workflowRunService, logger }) =>
    actionItems({ kysely, catalogSheets, workflowService, workflowRunService, logger }),
})

export const mailSettings = pikkuSessionlessFunc({
  description:
    'Read or change which mailbox email checks read, and whether they run by themselves.',
  auth: false,
  input: MailSettingsInput,
  output: MailSettings,
  func: async (_services, change) => {
    const { mailbox: address, enabled: automatic } = change
    const changed = address !== undefined || automatic !== undefined
    if (changed) refuseInPreview()
    const { mailbox, enabled } = changed
      ? saveMailSettings({
          ...(address !== undefined && { mailbox: address || null }),
          ...(automatic !== undefined && { enabled: automatic }),
        })
      : settings()
    return { mailbox: mailbox ?? null, enabled }
  },
})
