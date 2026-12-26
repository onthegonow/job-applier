import { wireHTTP } from '#pikku/http'
import { localOperator } from '../middleware/local-operator.middleware.js'
import { readPreviewState } from '../functions/editor/preview.function.js'
wireHTTP({
  method: 'post',
  route: '/editor/preview',
  auth: false,
  func: readPreviewState,
  middleware: [localOperator],
})
