import { pikkuSessionlessFunc } from '#pikku/function'
import { announcement } from '../../job-applier/action-calls.js'
import { actionItems } from '../../job-applier/action-items.js'
import { claimNotices, menuState } from '../../job-applier/notify.js'
import {
  ClaimedNotices,
  ClaimNoticesInput,
  MenuState,
  MenuStateInput,
} from '../../schemas/actions/notify.schemas.js'

/** macOS shows about four lines of a notification, and the last one asks. */
const linesShown = 2

export const readMenuState = pikkuSessionlessFunc({
  description: 'Say for the menu-bar icon whether work runs, work waits or everything is paused.',
  auth: false,
  readonly: true,
  input: MenuStateInput,
  output: MenuState,
  func: async ({ kysely }) => menuState(kysely),
})

export const claimNotifications = pikkuSessionlessFunc({
  description:
    'Record which Needs-you items the Mac app is about to notify about and return the new ones with the words for them, so no item notifies twice.',
  auth: false,
  input: ClaimNoticesInput,
  output: ClaimedNotices,
  func: async (
    { kysely, catalogSheets, workflowService, workflowRunService, logger },
    { keys, shown },
  ) => {
    const fresh = (await claimNotices(kysely, keys, shown)).keys
    if (!shown || !fresh.length) return { keys: fresh, text: null }
    const services = { kysely, catalogSheets, workflowService, workflowRunService, logger }
    // What was settled in the meantime is left out.
    const items = (await actionItems(services)).items.filter(({ key }) => fresh.includes(key))
    return { keys: fresh, text: announcement(items, linesShown) || null }
  },
})
