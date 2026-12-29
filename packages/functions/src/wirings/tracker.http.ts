import { wireHTTP } from '#pikku/http'
import {
  readJobTracker,
  setTrackerArchive,
  readSubmittedApplication,
  readEarlierVersion,
  getJobBoards,
  changeJobTracker,
  getBrowserRequest,
  focusApplication,
} from '../functions/editor/tracker.function.js'
import { localOperator } from '../middleware/local-operator.middleware.js'
wireHTTP({
  method: 'post',
  route: '/editor/tracker',
  auth: false,
  func: readJobTracker,
  middleware: [localOperator],
})
wireHTTP({
  method: 'post',
  route: '/editor/tracker/archive',
  auth: false,
  func: setTrackerArchive,
  middleware: [localOperator],
})
wireHTTP({
  method: 'post',
  route: '/editor/tracker/change',
  auth: false,
  func: changeJobTracker,
  middleware: [localOperator],
})
wireHTTP({
  method: 'post',
  route: '/editor/browser-request',
  auth: false,
  func: getBrowserRequest,
  middleware: [localOperator],
})

wireHTTP({
  method: 'post',
  route: '/editor/tracker/boards',
  auth: false,
  func: getJobBoards,
  middleware: [localOperator],
})

wireHTTP({
  method: 'post',
  route: '/editor/focus-application',
  auth: false,
  func: focusApplication,
  middleware: [localOperator],
})

wireHTTP({
  method: 'post',
  route: '/editor/submission',
  auth: false,
  func: readSubmittedApplication,
  middleware: [localOperator],
})

wireHTTP({
  method: 'post',
  route: '/editor/submission/version',
  auth: false,
  func: readEarlierVersion,
  middleware: [localOperator],
})
