import { wireHTTP } from '#pikku/http'
import {
  answerAssistantTaskStep,
  claimAssistantTask,
  listAssistantTasks,
  readAssistantTaskPart,
  releaseAssistantTask,
  submitAssistantTask,
  waitForAssistantTasks,
} from '../functions/assistant/tasks.function.js'
import { checkTextProvider } from '../functions/assistant/text-task.function.js'
import { assistantOnly, heardFromThread } from '../middleware/assistant-access.middleware.js'
import { localOperator } from '../middleware/local-operator.middleware.js'

wireHTTP({
  method: 'post',
  route: '/assistant/tasks/list',
  auth: false,
  func: listAssistantTasks,
  middleware: [localOperator, assistantOnly, heardFromThread],
})
wireHTTP({
  method: 'post',
  route: '/assistant/tasks/claim',
  auth: false,
  func: claimAssistantTask,
  middleware: [localOperator, assistantOnly, heardFromThread],
})
wireHTTP({
  method: 'post',
  route: '/assistant/tasks/part',
  auth: false,
  func: readAssistantTaskPart,
  middleware: [localOperator, assistantOnly, heardFromThread],
})
wireHTTP({
  method: 'post',
  route: '/assistant/tasks/step',
  auth: false,
  func: answerAssistantTaskStep,
  middleware: [localOperator, assistantOnly, heardFromThread],
})
wireHTTP({
  method: 'post',
  route: '/assistant/tasks/submit',
  auth: false,
  func: submitAssistantTask,
  middleware: [localOperator, assistantOnly, heardFromThread],
})
wireHTTP({
  method: 'post',
  route: '/assistant/tasks/release',
  auth: false,
  func: releaseAssistantTask,
  middleware: [localOperator, assistantOnly, heardFromThread],
})
wireHTTP({
  method: 'post',
  route: '/assistant/tasks/wait',
  auth: false,
  func: waitForAssistantTasks,
  middleware: [localOperator, assistantOnly],
})
wireHTTP({
  method: 'post',
  route: '/assistant/check',
  auth: false,
  func: checkTextProvider,
  middleware: [localOperator],
})
