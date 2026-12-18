import { wireHTTP } from '#pikku/http'
import { localOperator } from '../middleware/local-operator.middleware.js'
import {
  readExtractionContext,
  applyReviewedExtraction,
  readDocumentAssessment,
  editDocumentCitation,
  requestDocumentAssessment,
  finishDocumentAssessment,
  listPendingAssessments,
} from '../functions/editor/assessment.function.js'

wireHTTP({
  method: 'post',
  route: '/editor/extraction/context',
  func: readExtractionContext,
  auth: false,
  middleware: [localOperator],
})
wireHTTP({
  method: 'post',
  route: '/editor/extraction/save',
  func: applyReviewedExtraction,
  auth: false,
  middleware: [localOperator],
})
wireHTTP({
  method: 'post',
  route: '/editor/assessment/read',
  func: readDocumentAssessment,
  auth: false,
  middleware: [localOperator],
})
wireHTTP({
  method: 'post',
  route: '/editor/assessment/request',
  func: requestDocumentAssessment,
  auth: false,
  middleware: [localOperator],
})
wireHTTP({
  method: 'post',
  route: '/editor/assessment/finish',
  func: finishDocumentAssessment,
  auth: false,
  middleware: [localOperator],
})
wireHTTP({
  method: 'post',
  route: '/editor/assessment/pending',
  func: listPendingAssessments,
  auth: false,
  middleware: [localOperator],
})

wireHTTP({
  method: 'post',
  route: '/editor/assessment/citation',
  func: editDocumentCitation,
  auth: false,
  middleware: [localOperator],
})
