import { wireHTTP } from '#pikku/http'
import {
  readClinicSearch,
  startClinicSearch,
} from '../functions/health-outreach/find-clinics.function.js'
import {
  changeHealthProspect,
  deleteHealthProspect,
  readHealthProspects,
} from '../functions/health-outreach/prospects.function.js'
import { localOperator } from '../middleware/local-operator.middleware.js'

wireHTTP({
  method: 'post',
  route: '/health-outreach/read',
  auth: false,
  func: readHealthProspects,
  middleware: [localOperator],
})
wireHTTP({
  method: 'post',
  route: '/health-outreach/change',
  auth: false,
  func: changeHealthProspect,
  middleware: [localOperator],
})
wireHTTP({
  method: 'post',
  route: '/health-outreach/delete',
  auth: false,
  func: deleteHealthProspect,
  middleware: [localOperator],
})
wireHTTP({
  method: 'post',
  route: '/health-outreach/search/start',
  auth: false,
  func: startClinicSearch,
  middleware: [localOperator],
})
wireHTTP({
  method: 'post',
  route: '/health-outreach/search/read',
  auth: false,
  func: readClinicSearch,
  middleware: [localOperator],
})
