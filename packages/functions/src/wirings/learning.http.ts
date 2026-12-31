import { wireHTTP } from '#pikku/http'
import { localOperator } from '../middleware/local-operator.middleware.js'
import {
  listResumeRules,
  saveResumeRule,
  switchResumeRule,
  confirmResumeRule,
  forgetResumeRule,
  setResumeLearning,
  readRequirementLines,
  readRunRules,
  removeRequirementLine,
} from '../functions/editor/learning.function.js'
import {
  fillApprovedLines,
  readRuleSuggestions,
  startRuleSuggestions,
} from '../functions/workflow/learning.function.js'
wireHTTP({
  method: 'post',
  route: '/editor/rules/list',
  func: listResumeRules,
  auth: false,
  middleware: [localOperator],
})
wireHTTP({
  method: 'post',
  route: '/editor/rules/save',
  func: saveResumeRule,
  auth: false,
  middleware: [localOperator],
})
wireHTTP({
  method: 'post',
  route: '/editor/rules/switch',
  func: switchResumeRule,
  auth: false,
  middleware: [localOperator],
})
wireHTTP({
  method: 'post',
  route: '/editor/rules/confirm',
  func: confirmResumeRule,
  auth: false,
  middleware: [localOperator],
})
wireHTTP({
  method: 'post',
  route: '/editor/rules/forget',
  func: forgetResumeRule,
  auth: false,
  middleware: [localOperator],
})
wireHTTP({
  method: 'post',
  route: '/editor/rules/settings',
  func: setResumeLearning,
  auth: false,
  middleware: [localOperator],
})
wireHTTP({
  method: 'post',
  route: '/editor/rules/run',
  func: readRunRules,
  auth: false,
  middleware: [localOperator],
})
wireHTTP({
  method: 'post',
  route: '/editor/rules/suggest',
  func: startRuleSuggestions,
  auth: false,
  middleware: [localOperator],
})
wireHTTP({
  method: 'post',
  route: '/editor/rules/suggest/status',
  func: readRuleSuggestions,
  auth: false,
  middleware: [localOperator],
})
wireHTTP({
  method: 'post',
  route: '/editor/requirement-lines',
  func: readRequirementLines,
  auth: false,
  middleware: [localOperator],
})
wireHTTP({
  method: 'post',
  route: '/editor/requirement-lines/remove',
  func: removeRequirementLine,
  auth: false,
  middleware: [localOperator],
})
// The launch hook calls this by name, and Pikku only registers functions that are wired.
wireHTTP({
  method: 'post',
  route: '/editor/approved-lines/missing',
  auth: false,
  func: fillApprovedLines,
  middleware: [localOperator],
})
