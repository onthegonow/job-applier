import { wireHTTP } from '#pikku/http'
import {
  captureLocalSubmissionForm,
  editLocalSubmissionAnswer,
  editLocalSubmissionQuestion,
  listLocalSubmissionQuestions,
  getLocalSubmissionForm,
  goOnInBrowser,
  listLocalApprovedAnswerEvidence,
  listLocalSubmissionAnswerHistory,
  listLocalSubmissionForms,
} from '../functions/forms/forms.function.js'
import { readAnswerFill, startAnswerFill } from '../functions/forms/answer-fill.function.js'
import { formPreferences } from '../functions/forms/form-preferences.function.js'
import { localOperator } from '../middleware/local-operator.middleware.js'

wireHTTP({
  method: 'post',
  route: '/forms/preferences',
  func: formPreferences,
  auth: false,
  middleware: [localOperator],
})
wireHTTP({
  method: 'post',
  route: '/forms/capture',
  func: captureLocalSubmissionForm,
  auth: false,
  middleware: [localOperator],
})
wireHTTP({
  method: 'get',
  route: '/forms/jobs/:jobId',
  func: listLocalSubmissionForms,
  auth: false,
  middleware: [localOperator],
})
wireHTTP({
  method: 'get',
  route: '/forms/jobs/:jobId/:formId',
  func: getLocalSubmissionForm,
  auth: false,
  middleware: [localOperator],
})
wireHTTP({
  method: 'post',
  route: '/forms/answers',
  func: editLocalSubmissionAnswer,
  auth: false,
  middleware: [localOperator],
})
wireHTTP({
  method: 'get',
  route: '/forms/jobs/:jobId/:formId/history',
  func: listLocalSubmissionAnswerHistory,
  auth: false,
  middleware: [localOperator],
})
wireHTTP({
  method: 'get',
  route: '/forms/evidence',
  func: listLocalApprovedAnswerEvidence,
  auth: false,
  middleware: [localOperator],
})

wireHTTP({
  method: 'get',
  route: '/forms/questions',
  func: listLocalSubmissionQuestions,
  auth: false,
  middleware: [localOperator],
})
wireHTTP({
  method: 'post',
  route: '/forms/questions',
  func: editLocalSubmissionQuestion,
  auth: false,
  middleware: [localOperator],
})
wireHTTP({
  method: 'post',
  route: '/forms/fill/start',
  func: startAnswerFill,
  auth: false,
  middleware: [localOperator],
})
wireHTTP({
  method: 'post',
  route: '/forms/fill/read',
  func: readAnswerFill,
  auth: false,
  middleware: [localOperator],
})
wireHTTP({
  method: 'post',
  route: '/forms/go-on',
  func: goOnInBrowser,
  auth: false,
  middleware: [localOperator],
})
