import { pikkuSessionlessFunc } from '#pikku/function'
import {
  ImportResult,
  InterviewDetail,
  InterviewIdInput,
  InterviewList,
  InterviewListInput,
  InterviewScores,
  MapInterviewInput,
  TranscriptFileInput,
  TranscriptPasteInput,
  TranscriptUploadInput,
  TranscriptUploadOutput,
} from '../../interviews/interview.schemas.js'
import {
  importTranscript,
  importTranscriptFile,
  mapInterview,
  removeInterview,
  transcriptUpload,
} from '../../interviews/interview-store.js'
import { PrepInput, PrepSheet, readPrep } from '../../interviews/prep.js'
import {
  lastRun,
  listInterviews,
  readingWork,
  readInterview,
  scoringWork,
} from '../../interviews/interview-view.js'
import { transcriptOf } from '../../interviews/read-transcript.js'
import { clearTask } from '../../providers/registry.js'
import { parseTranscriptText } from '../../interviews/transcript-text.js'

export const getInterviews = pikkuSessionlessFunc({
  description: 'List the imported interviews, newest first.',
  auth: false,
  readonly: true,
  input: InterviewListInput,
  output: InterviewList,
  func: async ({ kysely }) => listInterviews(kysely),
})

export const getInterview = pikkuSessionlessFunc({
  description: 'Read one interview with its questions, requirements, answers and transcript.',
  auth: false,
  input: InterviewIdInput,
  output: InterviewDetail,
  func: async ({ kysely, workflowService }, { interviewId }) =>
    readInterview({ kysely, workflowService }, interviewId),
})

export const readInterviewPrep = pikkuSessionlessFunc({
  mcp: true,
  description:
    'Read the prep sheet for one opportunity’s next interview, from its earlier rounds: questions to practise, what the company needs, and answers to use again.',
  auth: false,
  readonly: true,
  input: PrepInput,
  output: PrepSheet,
  func: async ({ kysely }, { jobId }) => readPrep({ kysely }, jobId),
})

export const readInterviewScores = pikkuSessionlessFunc({
  mcp: true,
  description:
    'Read one interview’s questions and requirements with the score of each answer, a stronger example, and what to prepare for the next round. Scores run from 1 to 4 and are a review aid. The IDs are in the rounds of readInterviewPrep.',
  auth: false,
  input: InterviewIdInput,
  output: InterviewScores,
  func: async ({ kysely, workflowService }, { interviewId }) => {
    const {
      segments: _,
      leftOut: __,
      ...scores
    } = await readInterview({ kysely, workflowService }, interviewId)
    return scores
  },
})

export const requestTranscriptUpload = pikkuSessionlessFunc({
  description: 'Sign a short-lived upload for one transcript file.',
  auth: false,
  input: TranscriptUploadInput,
  output: TranscriptUploadOutput,
  func: async ({ content }, { name, contentType }) => transcriptUpload(content, name, contentType),
})

export const importUploadedTranscript = pikkuSessionlessFunc({
  description: 'Import an uploaded transcript file and keep the original.',
  auth: false,
  input: TranscriptFileInput,
  output: ImportResult,
  func: async ({ kysely, content, logger }, data, { rpc }) => {
    const imported = await importTranscriptFile(kysely, content, data)
    // The import is saved by now, so a reading that cannot start leaves a button to start it.
    await rpc
      .invoke('startInterviewReading', { interviewId: imported.id })
      .catch((error) => logger.warn('Reading an interview did not start.', error))
    return imported
  },
})

export const importPastedTranscript = pikkuSessionlessFunc({
  description: 'Import pasted transcript text.',
  auth: false,
  input: TranscriptPasteInput,
  output: ImportResult,
  func: async ({ kysely, logger }, { title, text }, { rpc }) => {
    const imported = await importTranscript(kysely, parseTranscriptText(title, text))
    // The import is saved by now, so a reading that cannot start leaves a button to start it.
    await rpc
      .invoke('startInterviewReading', { interviewId: imported.id })
      .catch((error) => logger.warn('Reading an interview did not start.', error))
    return imported
  },
})

export const attachInterview = pikkuSessionlessFunc({
  description: 'Attach an interview to a tracked role and interview round, or detach it.',
  auth: false,
  input: MapInterviewInput,
  func: async ({ kysely }, data) => mapInterview(kysely, data),
})

export const deleteInterview = pikkuSessionlessFunc({
  description: 'Delete an interview, its transcript, its items and the stored file.',
  auth: false,
  input: InterviewIdInput,
  func: async ({ kysely, content, workflowService }, { interviewId }) => {
    const latest = await transcriptOf(kysely, interviewId).catch(() => undefined)
    await removeInterview(kysely, content, interviewId)
    if (!latest) return
    // Work still under way holds the transcript in its task. Without it, the run ends.
    for (const work of [readingWork, scoringWork]) {
      const run = await lastRun({ kysely, workflowService }, work(interviewId, latest.revision))
      if (!run) continue
      const tasks = await kysely
        .selectFrom('jobApplierAssistantTasks')
        .select(['taskId', 'provider'])
        .where('runId', '=', run.id)
        .execute()
      for (const task of tasks) await clearTask(kysely, task)
    }
  },
})
