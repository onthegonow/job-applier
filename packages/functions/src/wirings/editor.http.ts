import { wireHTTP } from '#pikku/http'
import { localOperator } from '../middleware/local-operator.middleware.js'
import {
  listOpportunities,
  getJobArchive,
  editCoverLetter,
  printCoverLetter,
} from '../functions/editor/letter.function.js'
wireHTTP({
  method: 'post',
  route: '/editor/listOpportunities',
  func: listOpportunities,
  auth: false,
  middleware: [localOperator],
})
wireHTTP({
  method: 'post',
  route: '/editor/getJobArchive',
  func: getJobArchive,
  auth: false,
  middleware: [localOperator],
})
wireHTTP({
  method: 'post',
  route: '/editor/editCoverLetter',
  func: editCoverLetter,
  auth: false,
  middleware: [localOperator],
})
wireHTTP({
  method: 'post',
  route: '/editor/printCoverLetter',
  func: printCoverLetter,
  auth: false,
  middleware: [localOperator],
})
import {
  getComparison,
  saveComparison,
  getResume,
  saveResume,
} from '../functions/editor/resume.function.js'
import { previewResumePdf } from '../functions/editor/preview-resume.function.js'
wireHTTP({
  method: 'post',
  route: '/editor/getComparison',
  func: getComparison,
  auth: false,
  middleware: [localOperator],
})
wireHTTP({
  method: 'post',
  route: '/editor/saveComparison',
  func: saveComparison,
  auth: false,
  middleware: [localOperator],
})
wireHTTP({
  method: 'post',
  route: '/editor/getResume',
  func: getResume,
  auth: false,
  middleware: [localOperator],
})
wireHTTP({
  method: 'post',
  route: '/editor/previewResumePdf',
  func: previewResumePdf,
  auth: false,
  middleware: [localOperator],
})
wireHTTP({
  method: 'post',
  route: '/editor/saveResume',
  func: saveResume,
  auth: false,
  middleware: [localOperator],
})
import { documentAnnotations } from '../functions/editor/annotations.function.js'
wireHTTP({
  method: 'post',
  route: '/editor/annotations',
  func: documentAnnotations,
  auth: false,
  middleware: [localOperator],
})
