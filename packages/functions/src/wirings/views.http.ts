import { wireHTTP } from '#pikku/http'
import { readViews, saveView } from '../functions/app/views.function.js'
import { localOperator } from '../middleware/local-operator.middleware.js'

wireHTTP({
  method: 'post',
  route: '/editor/views',
  func: readViews,
  auth: false,
  middleware: [localOperator],
})
wireHTTP({
  method: 'post',
  route: '/editor/views/save',
  func: saveView,
  auth: false,
  middleware: [localOperator],
})
