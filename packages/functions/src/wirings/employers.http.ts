import { wireHTTP } from '#pikku/http'
import { localOperator } from '../middleware/local-operator.middleware.js'
import { sayWhoHires } from '../functions/employers/employers.function.js'

wireHTTP({
  method: 'post',
  route: '/editor/who-hires',
  auth: false,
  func: sayWhoHires,
  middleware: [localOperator],
})
