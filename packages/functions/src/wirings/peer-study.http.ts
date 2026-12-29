import { wireHTTP } from '#pikku/http'
import {
  commentOnPeerExamples,
  decidePeerSuggestion,
  deletePeerStudy,
  learnFromPeerPicks,
  listPeerStudies,
  readPeerStudy,
  startPeerStudy,
  votePeerProfile,
} from '../functions/app/peer-study.function.js'
import { localOperator } from '../middleware/local-operator.middleware.js'

wireHTTP({
  method: 'post',
  route: '/peers/list',
  auth: false,
  func: listPeerStudies,
  middleware: [localOperator],
})
wireHTTP({
  method: 'post',
  route: '/peers/read',
  auth: false,
  func: readPeerStudy,
  middleware: [localOperator],
})
wireHTTP({
  method: 'post',
  route: '/peers/start',
  auth: false,
  func: startPeerStudy,
  middleware: [localOperator],
})
wireHTTP({
  method: 'post',
  route: '/peers/vote',
  auth: false,
  func: votePeerProfile,
  middleware: [localOperator],
})
wireHTTP({
  method: 'post',
  route: '/peers/decide',
  auth: false,
  func: decidePeerSuggestion,
  middleware: [localOperator],
})
wireHTTP({
  method: 'post',
  route: '/peers/delete',
  auth: false,
  func: deletePeerStudy,
  middleware: [localOperator],
})
wireHTTP({
  method: 'post',
  route: '/peers/comment',
  auth: false,
  func: commentOnPeerExamples,
  middleware: [localOperator],
})
wireHTTP({
  method: 'post',
  route: '/peers/learn',
  auth: false,
  func: learnFromPeerPicks,
  middleware: [localOperator],
})
