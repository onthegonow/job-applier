import { wireHTTP } from '#pikku/http'
import {
  readSearchPriorities,
  saveSearchPriorities,
} from '../functions/app/search-priorities.function.js'
import { localOperator } from '../middleware/local-operator.middleware.js'

wireHTTP({
  method: 'post',
  route: '/search/priorities/read',
  auth: false,
  func: readSearchPriorities,
  middleware: [localOperator],
})
wireHTTP({
  method: 'post',
  route: '/search/priorities/save',
  auth: false,
  func: saveSearchPriorities,
  middleware: [localOperator],
})
