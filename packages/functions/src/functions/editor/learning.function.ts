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
import { approvedLineView } from '../../learning/approvals.js'
import { takeInByHand } from '../../job-applier/outreach-check.js'
import { removeMatch, restoreMatch } from '../../learning/removed-matches.js'
import { requirementLines } from '../../learning/requirement-lines.js'
import {
  NoInput,
  RecordedEdit,
  RecoverDecisionsInput,
  RecoveredDecisions,
  RemoveMatchInput,
  ApprovedLineInput,
  ApprovedLineView,
  RequirementLines,
  RequirementLinesInput,
  SentNote,
  SentNoteKept,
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
  mcp: true,
  description:
    'List the learned and typed rules: for one résumé (`resume`), for messages to one kind of person (`personGroup`), for one factor of the job scores, learned from the jobs the person starred (`factor`), or patterns across résumés (none of them). Each has its text, its `status` (`on`, `off`, or `suggested` while it waits for the person), what it is based on and its `ruleId` for switchResumeRule. While `enabled` is false, no rule is used.',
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
  func: async ({ kysely }, input, { rpc }) => {
    const problem = await saveRule(kysely, input)
    if (!problem && input.ruleId) await rpc.invoke('scoreBySentences', { ruleId: input.ruleId })
    return { problem }
  },
})

export const switchResumeRule = pikkuSessionlessFunc({
  mcp: true,
  description:
    'Switch one rule on or off. Call it only when the person asks for that exact rule in this conversation, and never by yourself, also not for a rule that is suggested or that seems right. Take the `ruleId` from listResumeRules. If more than one rule could be meant, read them out and ask which. Then say the text of the rule and whether it is on now. With a `problem` nothing was changed: `full` means that as many rules are on as can be, so the person has to switch another one off first.',
  auth: false,
  input: SwitchRuleInput,
  output: RuleSaved,
  func: async ({ kysely }, input, { rpc }) => {
    const problem = await switchRule(kysely, input)
    if (!problem) await rpc.invoke('scoreBySentences', { ruleId: input.ruleId })
    return { problem }
  },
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
  func: async ({ kysely }, { ruleId }, { rpc }) => {
    const problem = await forgetRule(kysely, ruleId)
    await rpc.invoke('scoreBySentences', {})
    return { problem }
  },
})

export const setResumeLearning = pikkuSessionlessFunc({
  description: 'Switch every rule and every suggestion of new rules on or off together.',
  auth: false,
  input: RuleSettings,
  output: RuleSettings,
  func: async ({ kysely }, input, { rpc }) => {
    await setLearning(kysely, input.enabled)
    await rpc.invoke('scoreBySentences', {})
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

export const readApprovedLine = pikkuSessionlessFunc({
  mcp: true,
  description:
    'Read one approval of a résumé line or letter sentence in its context: the paragraph or résumé section around it in the version that the person approved, the requirements it answered and that job’s posting. `uses` lists every job it was approved in, with the dates it was exported or submitted. Those with `adapted` have a small change of the wording. Take the approvalId from readRequirementLines.',
  auth: false,
  readonly: true,
  input: ApprovedLineInput,
  output: ApprovedLineView,
  func: async ({ kysely }, input) => approvedLineView(kysely, input),
})

export const recordSentNote = pikkuSessionlessFunc({
  mcp: true,
  description:
    'Keep one first message or invitation note that the person sent on LinkedIn by hand, outside the app, among their approved messages, so that later drafts can start from it. Give the text exactly as it was sent, never a reply or a later message of the conversation. The same text to the same person is kept once, so calling this again changes only the outcome. The assistant then sorts it by the kind of person and the kind of role. With `jobId` and `profile`, a draft that the app has for that person on that job shows the note as sent. Nobody is written to.',
  auth: false,
  input: SentNote,
  output: SentNoteKept,
  func: async ({ kysely }, note, { rpc }) => {
    const kept = await takeInByHand(kysely, note)
    await rpc.invoke('sortMessagesSoon')
    return kept
  },
})

export const readRequirementLines = pikkuSessionlessFunc({
  mcp: true,
  description:
    'List every requirement with the approved résumé lines or letter sentences that show it, without a limit, and each job they were approved in. The writers get the ones that fit a job by themselves. readApprovedLine shows one in its context.',
  auth: false,
  readonly: true,
  input: RequirementLinesInput,
  output: RequirementLines,
  func: async ({ kysely, catalogSheets, workflowService }, input) =>
    requirementLines({ kysely, catalogSheets, workflowService }, input),
})

export const removeRequirementLine = pikkuSessionlessFunc({
  description:
    'Record that a wording does not show a requirement, wherever it stands, or take that back. No résumé or letter changes.',
  auth: false,
  input: RemoveMatchInput,
  output: RemoveMatchInput,
  func: async ({ kysely }, input) => {
    const { text, requirementId: id, requirement } = input
    const change = input.removed ? removeMatch : restoreMatch
    await change(kysely, text, { id, text: requirement })
    return input
  },
})
