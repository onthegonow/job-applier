import { wireHTTP } from '#pikku/http'
import {
  acknowledgeMainThread,
  callOperatorTool,
  listOperatorTools,
  pollMainThread,
} from '../functions/operator/operator.function.js'
import { assistantOnly } from '../middleware/assistant-access.middleware.js'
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
// The main thread's scheduled check. Reading is apart from everything that acts, so it may run
// with nobody there.
wireHTTP({
  method: 'post',
  route: '/assistant/updates/poll',
  auth: false,
  func: pollMainThread,
  middleware: [localOperator, assistantOnly],
})
wireHTTP({
  method: 'post',
  route: '/assistant/updates/acknowledge',
  auth: false,
  func: acknowledgeMainThread,
  middleware: [localOperator, assistantOnly],
})
