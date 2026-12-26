import { wireHTTP } from '#pikku/http'
import { localOperator } from '../middleware/local-operator.middleware.js'
import {
  createScoutIntake,
  showScoutIntake,
  submitScoutIntake,
} from '../functions/scout/intake.function.js'
import {
  listScoutPostings,
  planScoutTracker,
  reviewScoutBatch,
} from '../functions/scout/planning.function.js'

wireHTTP({
  method: 'post',
  route: '/scout/intakes',
  func: createScoutIntake,
  auth: false,
  middleware: [localOperator],
})
wireHTTP({
  method: 'get',
  route: '/scout/intake/:token',
  func: showScoutIntake,
  auth: false,
  middleware: [localOperator],
})
wireHTTP({
  method: 'post',
  route: '/scout/intake/:token',
  func: submitScoutIntake,
  auth: false,
  middleware: [localOperator],
})
wireHTTP({
  method: 'get',
  route: '/scout/jobs',
  func: listScoutPostings,
  auth: false,
  middleware: [localOperator],
})
wireHTTP({
  method: 'post',
  route: '/scout/review',
  func: reviewScoutBatch,
  auth: false,
  middleware: [localOperator],
})
wireHTTP({
  method: 'post',
  route: '/scout/sheets-plan',
  func: planScoutTracker,
  auth: false,
  middleware: [localOperator],
})
