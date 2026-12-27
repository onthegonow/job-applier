import { wireHTTP } from '#pikku/http'
import {
  attachInterview,
  deleteInterview,
  getInterview,
  getInterviews,
  importPastedTranscript,
  importUploadedTranscript,
  readInterviewPrep,
  requestTranscriptUpload,
} from '../functions/interviews/interview.function.js'
import { startInterviewReading } from '../functions/interviews/reading.function.js'
import { startInterviewScoring } from '../functions/interviews/scoring.function.js'
import {
  decideInterviewReply,
  getInterviewReplies,
  saveInterviewReplyDraft,
  settleInterviewReplySend,
} from '../functions/interviews/schedule.function.js'
import { localOperator } from '../middleware/local-operator.middleware.js'

wireHTTP({
  method: 'post',
  route: '/interviews/read-transcript',
  auth: false,
  func: startInterviewReading,
  middleware: [localOperator],
})
wireHTTP({
  method: 'post',
  route: '/interviews/score',
  auth: false,
  func: startInterviewScoring,
  middleware: [localOperator],
})
wireHTTP({
  method: 'post',
  route: '/interviews/list',
  auth: false,
  func: getInterviews,
  middleware: [localOperator],
})
wireHTTP({
  method: 'post',
  route: '/interviews/read',
  auth: false,
  func: getInterview,
  middleware: [localOperator],
})
wireHTTP({
  method: 'post',
  route: '/interviews/prep',
  auth: false,
  func: readInterviewPrep,
  middleware: [localOperator],
})
wireHTTP({
  method: 'post',
  route: '/interviews/upload',
  auth: false,
  func: requestTranscriptUpload,
  middleware: [localOperator],
})
wireHTTP({
  method: 'post',
  route: '/interviews/import-file',
  auth: false,
  func: importUploadedTranscript,
  middleware: [localOperator],
})
wireHTTP({
  method: 'post',
  route: '/interviews/import-text',
  auth: false,
  func: importPastedTranscript,
  middleware: [localOperator],
})
wireHTTP({
  method: 'post',
  route: '/interviews/attach',
  auth: false,
  func: attachInterview,
  middleware: [localOperator],
})
wireHTTP({
  method: 'post',
  route: '/interviews/delete',
  auth: false,
  func: deleteInterview,
  middleware: [localOperator],
})
wireHTTP({
  method: 'post',
  route: '/interviews/replies',
  auth: false,
  func: getInterviewReplies,
  middleware: [localOperator],
})
wireHTTP({
  method: 'post',
  route: '/interviews/reply-draft',
  auth: false,
  func: saveInterviewReplyDraft,
  middleware: [localOperator],
})
wireHTTP({
  method: 'post',
  route: '/interviews/reply-decision',
  auth: false,
  func: decideInterviewReply,
  middleware: [localOperator],
})
wireHTTP({
  method: 'post',
  route: '/interviews/reply-outcome',
  auth: false,
  func: settleInterviewReplySend,
  middleware: [localOperator],
})
