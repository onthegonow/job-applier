import { pikkuSessionlessFunc } from '#pikku/function'
import { recoverDecisions } from '../../learning/backfill.js'
import { recordEdit } from '../../learning/learning-store.js'
import {
  confirmRule,
  forgetRule,
  listRules,
  runRules,
  saveRule,
  setLearning,
  switchRule,
} from '../../learning/rules.js'
import {
  NoInput,
  RecordedEdit,
  RecoverDecisionsInput,
  RecoveredDecisions,
  RuleKey,
  RulesView,
  RuleSaved,
  RuleSettings,
  RunRules,
  RunRulesInput,
  SavedEdit,
  SaveRuleInput,
  SwitchRuleInput,
} from '../../learning/learning.schemas.js'

export const recordResumeEdit = pikkuSessionlessFunc({
  description: 'Record what the person decided in a résumé save that has already succeeded.',
  auth: false,
  input: SavedEdit,
  output: RecordedEdit,
  func: async ({ kysely }, edit, { rpc }) => {
    const { length: events } = await recordEdit(kysely, edit)
    if (events && edit.jobId) await rpc.invoke('keepLinesSoon', { jobId: edit.jobId })
    return { events }
  },
})

export const recoverResumeDecisions = pikkuSessionlessFunc({
  description: 'Count the résumé decisions old runs can still show, and store them when asked.',
  auth: false,
  input: RecoverDecisionsInput,
  output: RecoveredDecisions,
  func: async ({ kysely }, input) => recoverDecisions(kysely, input),
})

export const listResumeRules = pikkuSessionlessFunc({
  description: 'List the résumé rules and patterns with what each is based on.',
  auth: false,
  readonly: true,
  input: NoInput,
  output: RulesView,
  func: async ({ kysely }) => listRules(kysely),
})

export const saveResumeRule = pikkuSessionlessFunc({
  description: 'Save a rule the person typed, or new wording for a rule. It never switches one on.',
  auth: false,
  input: SaveRuleInput,
  output: RuleSaved,
  func: async ({ kysely }, input) => ({ problem: await saveRule(kysely, input) }),
})

export const switchResumeRule = pikkuSessionlessFunc({
  description: 'Switch one rule on or off because the person asked.',
  auth: false,
  input: SwitchRuleInput,
  output: RuleSaved,
  func: async ({ kysely }, input) => ({ problem: await switchRule(kysely, input) }),
})

export const confirmResumeRule = pikkuSessionlessFunc({
  description: 'Keep a rule that has not been used for a while.',
  auth: false,
  input: RuleKey,
  output: RuleSaved,
  func: async ({ kysely }, { ruleId }) => ({ problem: await confirmRule(kysely, ruleId) }),
})

export const forgetResumeRule = pikkuSessionlessFunc({
  description: 'Delete a rule and its link to the decisions behind it.',
  auth: false,
  input: RuleKey,
  output: RuleSaved,
  func: async ({ kysely }, { ruleId }) => ({ problem: await forgetRule(kysely, ruleId) }),
})

export const setResumeLearning = pikkuSessionlessFunc({
  description: 'Switch every rule and every suggestion of new rules on or off together.',
  auth: false,
  input: RuleSettings,
  output: RuleSettings,
  func: async ({ kysely }, input) => {
    await setLearning(kysely, input.enabled)
    return input
  },
})

export const readRunRules = pikkuSessionlessFunc({
  description: 'Name the rules that shaped each suggestion of one run.',
  auth: false,
  readonly: true,
  input: RunRulesInput,
  output: RunRules,
  func: async ({ kysely }, { runId }) => runRules(kysely, runId),
})
