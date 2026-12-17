import { wireHTTP } from '#pikku/http'
import {
  getJobRequirements,
  listSelectedApplications,
} from '../functions/workflow/requirements.function.js'
import { localOperator } from '../middleware/local-operator.middleware.js'

wireHTTP({
  method: 'get',
  route: '/job-applier/requirements/:jobId',
  func: getJobRequirements,
  auth: false,
  middleware: [localOperator],
})

wireHTTP({
  method: 'get',
  route: '/job-applier/selected',
  func: listSelectedApplications,
  auth: false,
  middleware: [localOperator],
})
