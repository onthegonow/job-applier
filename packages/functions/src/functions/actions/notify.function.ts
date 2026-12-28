import { pikkuSessionlessFunc } from '#pikku/function'
import { claimNotices, menuState } from '../../job-applier/notify.js'
import {
  ClaimedNotices,
  ClaimNoticesInput,
  MenuState,
  MenuStateInput,
} from '../../schemas/actions/notify.schemas.js'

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
    'Record which Needs-you items the Mac app is about to notify about and return the new ones, so no item notifies twice.',
  auth: false,
  input: ClaimNoticesInput,
  output: ClaimedNotices,
  func: async ({ kysely }, { keys, shown }) => claimNotices(kysely, keys, shown),
})
