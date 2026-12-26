import { wireHTTP } from '#pikku/http'
import {
  attachInterview,
  deleteInterview,
  getInterview,
  getInterviews,
  importPastedTranscript,
  importUploadedTranscript,
  requestTranscriptUpload,
} from '../functions/interviews/interview.function.js'
import { localOperator } from '../middleware/local-operator.middleware.js'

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
