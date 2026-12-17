import { wireHTTP } from '#pikku/http'
import {
  decideApplicationReview,
  getJobApplierRun,
  startApplicationReview,
  startDiscovery,
} from '../functions/workflow/workflow-controls.function.js'
import { localOperator } from '../middleware/local-operator.middleware.js'

wireHTTP({
  method: 'post',
  route: '/job-applier/runs/discovery',
  func: startDiscovery,
  auth: false,
  middleware: [localOperator],
})
wireHTTP({
  method: 'post',
  route: '/job-applier/runs/application',
  func: startApplicationReview,
  auth: false,
  middleware: [localOperator],
})
wireHTTP({
  method: 'get',
  route: '/job-applier/runs/:runId',
  func: getJobApplierRun,
  auth: false,
  middleware: [localOperator],
})
wireHTTP({
  method: 'post',
  route: '/job-applier/runs/:runId/review',
  func: decideApplicationReview,
  auth: false,
  middleware: [localOperator],
})
