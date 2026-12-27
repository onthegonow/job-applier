import { wireHTTP } from '#pikku/http'
import { callOperatorTool, listOperatorTools } from '../functions/operator/operator.function.js'
import { localOperator } from '../middleware/local-operator.middleware.js'

// The main agent's tools, for either assistant. A tool is a function marked `mcp: true`.
wireHTTP({
  method: 'post',
  route: '/assistant/tools/list',
  auth: false,
  func: listOperatorTools,
  middleware: [localOperator],
})
wireHTTP({
  method: 'post',
  route: '/assistant/tools/call',
  auth: false,
  func: callOperatorTool,
  middleware: [localOperator],
})
