import { pikkuSessionlessFunc } from '#pikku/function'
import { pauseState, setPersonPause } from '../../job-applier/pause.js'
import { NoInput, PauseOutput, SetPauseInput } from '../../schemas/app/app.schemas.js'

export const getPause = pikkuSessionlessFunc({
  mcp: true,
  description: 'Say whether the person or an update has paused all work.',
  auth: false,
  readonly: true,
  input: NoInput,
  output: PauseOutput,
  func: async ({ kysely }) => pauseState({ kysely }),
})

export const setPause = pikkuSessionlessFunc({
  mcp: true,
  description:
    'Pause or resume schedules and workflow steps. A step that has started always finishes.',
  auth: false,
  input: SetPauseInput,
  output: PauseOutput,
  func: async ({ kysely, workflowService, workflowRunService }, { paused }) => {
    await setPersonPause({ kysely, workflowService, workflowRunService }, paused)
    return pauseState({ kysely })
  },
})
