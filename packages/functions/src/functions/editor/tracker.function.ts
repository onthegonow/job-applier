import { pendingLetterPdfs } from '../../job-applier/letter-pdf.js'
import { pikkuSessionlessFunc } from '#pikku/function'
import {
  TrackerInput,
  JobBoardDirectory,
  TrackerChange,
  TrackerData,
  TrackerRow,
  BrowserWorkInput,
  BrowserWork,
} from '../../job-applier/tracker.schemas.js'
import {
  readJobBoards,
  readTracker,
  updateTracker,
  browserWork,
} from '../../job-applier/tracker.js'

export const readJobTracker = pikkuSessionlessFunc({
  description: 'Load the local tracker with saved job progress and outstanding browser requests.',
  auth: false,
  readonly: true,
  input: TrackerInput,
  output: TrackerData,
  func: async ({ kysely, catalogSheets }) => readTracker(kysely, catalogSheets),
})
export const changeJobTracker = pikkuSessionlessFunc({
  description: 'Record a versioned change to a job or queue an explicit browser request.',
  auth: false,
  input: TrackerChange,
  output: TrackerRow,
  func: async ({ kysely, catalogSheets, logger }, data, { rpc }) => {
    const { ticket, action, letterChecked, ...row } = await updateTracker(
      kysely,
      catalogSheets,
      data,
    )
    if (letterChecked)
      for (const pdf of await pendingLetterPdfs({ kysely, catalogSheets, logger }, row.id)) {
        await rpc
          .startWorkflow('refreshLetterPdf', pdf)
          .catch(() => logger.warn('Cover letter PDF queued for recovery.'))
      }
    if (action)
      await rpc
        .startWorkflow('dispatchCodex', action)
        .catch(() => logger.warn('Codex request queued for recovery.'))
    if (ticket)
      await rpc
        .startWorkflow('researchCompany', ticket)
        .catch(() => logger.warn('Research is queued for recovery after a workflow start failure.'))
    return row
  },
})
export const getBrowserRequest = pikkuSessionlessFunc({
  description: 'Verify the exact form and revisions before a requested browser fill.',
  auth: false,
  readonly: true,
  input: BrowserWorkInput,
  output: BrowserWork,
  func: async ({ kysely, catalogSheets }, data) => browserWork(kysely, catalogSheets, data),
})

export const getJobBoards = pikkuSessionlessFunc({
  description: 'Read the locally imported job board directory with its original listing links.',
  auth: false,
  readonly: true,
  input: TrackerInput,
  output: JobBoardDirectory,
  func: async ({ kysely }) => readJobBoards(kysely),
})
