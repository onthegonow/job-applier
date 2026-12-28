import { pikkuSessionlessFunc } from '#pikku/function'
import { holdForUpdate, releaseUpdate, workInProgress } from '../../job-applier/pause.js'
import { installedVersion, saveFoundUpdate, updateStatus } from '../../job-applier/updates.js'
import {
  FoundUpdateInput,
  NoInput,
  PrepareUpdateOutput,
  ReleasedOutput,
  UpdateStatusOutput,
} from '../../schemas/app/app.schemas.js'

export const getAppUpdates = pikkuSessionlessFunc({
  description: 'Give the running version and the newest one the Mac app has found.',
  auth: false,
  readonly: true,
  input: NoInput,
  output: UpdateStatusOutput,
  func: async ({ kysely }) => updateStatus({ kysely }),
})

export const reportFoundUpdate = pikkuSessionlessFunc({
  description: 'Save what the Mac app heard from the update server, for a browser tab to show.',
  auth: false,
  input: FoundUpdateInput,
  output: UpdateStatusOutput,
  func: async ({ kysely }, found) => {
    await saveFoundUpdate({ kysely }, found)
    return updateStatus({ kysely })
  },
})

export const prepareForUpdate = pikkuSessionlessFunc({
  description: 'Hold new work for an update and count the steps still running. Safe to repeat.',
  auth: false,
  input: NoInput,
  output: PrepareUpdateOutput,
  func: async ({ kysely }) => {
    const held = await holdForUpdate({ kysely })
    return { held, working: workInProgress() }
  },
})

export const finishUpdate = pikkuSessionlessFunc({
  description: 'Lift the update’s hold, after an update or instead of one, and wake held work.',
  auth: false,
  input: NoInput,
  output: ReleasedOutput,
  func: async ({ kysely, workflowService, workflowRunService }) => {
    await releaseUpdate({ kysely, workflowService, workflowRunService })
    return { installed: installedVersion }
  },
})
