import { pikkuSessionlessFunc } from '#pikku/function'
import {
  ImportResult,
  InterviewDetail,
  InterviewIdInput,
  InterviewList,
  InterviewListInput,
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
import { listInterviews, readInterview } from '../../interviews/interview-view.js'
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
  readonly: true,
  input: InterviewIdInput,
  output: InterviewDetail,
  func: async ({ kysely }, { interviewId }) => readInterview(kysely, interviewId),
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
  func: async ({ kysely, content }, data) => importTranscriptFile(kysely, content, data),
})

export const importPastedTranscript = pikkuSessionlessFunc({
  description: 'Import pasted transcript text.',
  auth: false,
  input: TranscriptPasteInput,
  output: ImportResult,
  func: async ({ kysely }, { title, text }) =>
    importTranscript(kysely, parseTranscriptText(title, text)),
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
  func: async ({ kysely, content }, { interviewId }) =>
    removeInterview(kysely, content, interviewId),
})
