import { wireHTTP } from '#pikku/http'
import { readJobSearchRun, startJobSearch } from '../functions/app/job-search.function.js'
import { localOperator } from '../middleware/local-operator.middleware.js'

wireHTTP({
  method: 'post',
  route: '/search/run/start',
  auth: false,
  func: startJobSearch,
  middleware: [localOperator],
})
wireHTTP({
  method: 'post',
  route: '/search/run/read',
  auth: false,
  func: readJobSearchRun,
  middleware: [localOperator],
})
