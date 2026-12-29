import { wireHTTP } from '#pikku/http'
import { localOperator } from '../middleware/local-operator.middleware.js'
import {
  readLetterOutline,
  changeLetterOutline,
  startDocumentGeneration,
  getDocumentGeneration,
  decideDocumentProposal,
  answerResumeQuestion,
  readResumePlan,
} from '../functions/editor/outline.function.js'
wireHTTP({
  method: 'post',
  route: '/editor/outline/read',
  func: readLetterOutline,
  auth: false,
  middleware: [localOperator],
})
wireHTTP({
  method: 'post',
  route: '/editor/outline/save',
  func: changeLetterOutline,
  auth: false,
  middleware: [localOperator],
})
wireHTTP({
  method: 'post',
  route: '/editor/generation/start',
  func: startDocumentGeneration,
  auth: false,
  middleware: [localOperator],
})
wireHTTP({
  method: 'post',
  route: '/editor/generation/status',
  func: getDocumentGeneration,
  auth: false,
  middleware: [localOperator],
})
wireHTTP({
  method: 'post',
  route: '/editor/generation/resume',
  func: readResumePlan,
  auth: false,
  middleware: [localOperator],
})
wireHTTP({
  method: 'post',
  route: '/editor/generation/decide',
  func: decideDocumentProposal,
  auth: false,
  middleware: [localOperator],
})
wireHTTP({
  method: 'post',
  route: '/editor/generation/answer',
  func: answerResumeQuestion,
  auth: false,
  middleware: [localOperator],
})
