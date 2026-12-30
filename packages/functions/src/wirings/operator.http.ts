import { wireHTTP } from '#pikku/http'
import {
  acknowledgeMainThread,
  callOperatorTool,
  listOperatorTools,
  needsQuestion,
  pollMainThread,
} from '../functions/operator/operator.function.js'
import {
  bindMainThread,
  readMainThread,
  releaseMainThread,
} from '../functions/providers/main-thread.function.js'
import {
  anyPlugin,
  assistantOnly,
  currentPlugin,
  heardFromThread,
} from '../middleware/assistant-access.middleware.js'
import { localOperator } from '../middleware/local-operator.middleware.js'

// The main agent's tools, for either assistant. A tool is a function marked `mcp: true`.
wireHTTP({
  method: 'post',
  route: '/assistant/tools/list',
  auth: false,
  func: listOperatorTools,
  middleware: [localOperator, currentPlugin, heardFromThread],
})
wireHTTP({
  method: 'post',
  route: '/assistant/tools/call',
  auth: false,
  func: callOperatorTool,
  middleware: [localOperator, currentPlugin, heardFromThread],
})
// The hook that asks comes with the installed plugin, which can be older than the app.
wireHTTP({
  method: 'post',
  route: '/assistant/tools/question',
  auth: false,
  func: needsQuestion,
  middleware: [localOperator, anyPlugin],
})
// The main thread's scheduled check. Reading is apart from everything that acts, so it may run
// with nobody there.
wireHTTP({
  method: 'post',
  route: '/assistant/updates/poll',
  auth: false,
  func: pollMainThread,
  middleware: [localOperator, assistantOnly, heardFromThread],
})
wireHTTP({
  method: 'post',
  route: '/assistant/updates/acknowledge',
  auth: false,
  func: acknowledgeMainThread,
  middleware: [localOperator, assistantOnly, heardFromThread],
})
// Which thread is the main one. The tools server passes on who calls, so these need its token.
wireHTTP({
  method: 'post',
  route: '/assistant/thread/read',
  auth: false,
  func: readMainThread,
  middleware: [localOperator, assistantOnly, heardFromThread],
})
wireHTTP({
  method: 'post',
  route: '/assistant/thread/bind',
  auth: false,
  func: bindMainThread,
  middleware: [localOperator, assistantOnly, heardFromThread],
})
wireHTTP({
  method: 'post',
  route: '/assistant/thread/release',
  auth: false,
  func: releaseMainThread,
  middleware: [localOperator, assistantOnly, heardFromThread],
})
