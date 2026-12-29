import { wireHTTP } from '#pikku/http'
import {
  setRequirementPriority,
  getJobRequirements,
  listSelectedApplications,
  readRequirementExtraction,
  startRequirementExtraction,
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

wireHTTP({
  method: 'post',
  route: '/editor/requirements/extract',
  func: startRequirementExtraction,
  auth: false,
  middleware: [localOperator],
})

wireHTTP({
  method: 'post',
  route: '/editor/requirements/extraction',
  func: readRequirementExtraction,
  auth: false,
  middleware: [localOperator],
})

wireHTTP({
  method: 'post',
  route: '/editor/requirements/rank',
  func: setRequirementPriority,
  auth: false,
  middleware: [localOperator],
})
