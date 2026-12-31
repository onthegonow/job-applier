import { wireHTTP } from '#pikku/http'
import { localOperator } from '../middleware/local-operator.middleware.js'
import { readApprovedLine, readRequirementLines } from '../functions/editor/learning.function.js'

wireHTTP({
  method: 'post',
  route: '/editor/approved-line',
  func: readApprovedLine,
  auth: false,
  middleware: [localOperator],
})
wireHTTP({
  method: 'post',
  route: '/editor/requirement-lines',
  func: readRequirementLines,
  auth: false,
  middleware: [localOperator],
})
