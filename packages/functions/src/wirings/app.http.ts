import { wireHTTP } from '#pikku/http'
import { draftBugReport, markBugReported } from '../functions/app/bug-report.function.js'
import { getPause, setPause } from '../functions/app/pause.function.js'
import {
  finishUpdate,
  getAppUpdates,
  prepareForUpdate,
  reportFoundUpdate,
} from '../functions/app/updates.function.js'
import { localOperator } from '../middleware/local-operator.middleware.js'

wireHTTP({
  method: 'post',
  route: '/editor/updates',
  func: getAppUpdates,
  auth: false,
  middleware: [localOperator],
})
wireHTTP({
  method: 'post',
  route: '/editor/updates/found',
  func: reportFoundUpdate,
  auth: false,
  middleware: [localOperator],
})
wireHTTP({
  method: 'post',
  route: '/editor/updates/prepare',
  func: prepareForUpdate,
  auth: false,
  middleware: [localOperator],
})
wireHTTP({
  method: 'post',
  route: '/editor/updates/finish',
  func: finishUpdate,
  auth: false,
  middleware: [localOperator],
})
wireHTTP({
  method: 'post',
  route: '/editor/pause',
  func: getPause,
  auth: false,
  middleware: [localOperator],
})
wireHTTP({
  method: 'post',
  route: '/editor/pause/set',
  func: setPause,
  auth: false,
  middleware: [localOperator],
})
wireHTTP({
  method: 'post',
  route: '/editor/bug-report',
  func: draftBugReport,
  auth: false,
  middleware: [localOperator],
})
wireHTTP({
  method: 'post',
  route: '/editor/bug-report/sent',
  func: markBugReported,
  auth: false,
  middleware: [localOperator],
})
