import { wireHTTP } from '#pikku/http'
import {
  createResumeBranch,
  readResumeBranches,
} from '../functions/app/resume-branches.function.js'
import { localOperator } from '../middleware/local-operator.middleware.js'

wireHTTP({
  method: 'post',
  route: '/resume/branches/read',
  auth: false,
  func: readResumeBranches,
  middleware: [localOperator],
})
wireHTTP({
  method: 'post',
  route: '/resume/branches/create',
  auth: false,
  func: createResumeBranch,
  middleware: [localOperator],
})
