import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { parseSync, Visitor, type Expression, type Node } from 'oxc-parser'

// Pikku repeats a step five times when no number is given, so every step says how often.
const wirings = new URL('../../src/wirings/', import.meta.url)

// These only read or write local storage, so repeating them repeats no agent or network work.
const localStorageSteps = [
  'archiveCapturedJobs',
  'indexApplicationRecords',
  'publishCodexOutcome',
  'saveCompanyResearch',
  'saveInboxEvents',
  'settleCompanyResearch',
  'settleAssistantTurn',
]

type Call = { where: string; step: string; retries: number | undefined }

function literal(node: Node | undefined) {
  return node?.type === 'Literal' ? node.value : undefined
}

function retries(options: Expression | undefined, where: string) {
  if (!options) return undefined
  if (options.type !== 'ObjectExpression')
    assert.fail(where + ': step options must be an object literal')
  let value: number | undefined
  for (const property of options.properties) {
    if (property.type !== 'Property' || property.computed || property.key.type !== 'Identifier')
      assert.fail(where + ': step options must be an object literal with plain keys')
    if (property.key.name !== 'retries') continue
    const number = literal(property.value)
    if (typeof number !== 'number') assert.fail(where + ': retries must be a literal number')
    value = number
  }
  return value
}

function stepCalls() {
  const calls: Call[] = []
  const files = readdirSync(wirings).filter((file) => file.endsWith('.workflow.ts'))
  for (const file of files) {
    const source = readFileSync(new URL(file, wirings), 'utf8')
    const { program, errors } = parseSync(file, source)
    assert.deepEqual(errors, [], file)
    new Visitor({
      CallExpression({ callee, arguments: args, start }) {
        if (callee.type !== 'MemberExpression' || callee.computed) return
        if (callee.object.type !== 'Identifier' || callee.object.name !== 'workflow') return
        if (callee.property.name !== 'do') return
        const where = file + ':' + source.slice(0, start).split('\n').length
        const step = literal(args[1])
        if (typeof step !== 'string') assert.fail(where + ': the step must be a literal name')
        if (args[3]?.type === 'SpreadElement') assert.fail(where + ': spread step options')
        calls.push({ where, step, retries: retries(args[3], where) })
      },
    }).visit(program)
  }
  return calls
}

const calls = stepCalls()
const retriesOf = (step: string) => calls.filter((c) => c.step === step).map((c) => c.retries)

void test('every workflow step states how often Pikku may repeat it', () => {
  const withoutRetries = calls.filter((c) => c.retries === undefined)
  assert.deepEqual(
    withoutRetries.map((c) => c.where + ' ' + c.step),
    [],
  )
})

void test('work with another retry owner, or none, is never repeated by Pikku', () => {
  for (const step of [
    'startAssistantTurn',
    'sendOutreachMessage',
    'searchOutreachLeads',
    'writeCatalogRows',
    'reconcileApplications',
  ]) {
    assert.ok(retriesOf(step).length > 0, step + ' is no longer called')
    assert.deepEqual(
      retriesOf(step).filter((n) => n !== 0),
      [],
      step,
    )
  }
  // One place sends, one finds people and one checks replies.
  assert.deepEqual(retriesOf('sendOutreachMessage'), [0])
  assert.deepEqual(retriesOf('searchOutreachLeads'), [0, 0])
  for (const step of [
    'chooseOutreachMessages',
    'checkOutreachRecipients',
    'finishOutreach',
    'settleInterruptedOutreach',
  ])
    assert.ok(retriesOf(step).length > 0, step + ' is no longer called')
})

// Asking for text changes nothing, so a restart of the app in the middle of it only means to ask
// again. A failure of the assistant itself is asked again once, which `startTask` sees to. Steps
// that can read mail or a calendar through a connector are not here: their failures have no such end.
const asksForText = [
  'askCompanyWebsite',
  'askOutreachCompanies',
  'askWhoHires',
  'draftOutreachNotes',
  'startAnswerMatchTask',
  'startChoiceTask',
  'startComparisonTask',
  'startDocumentDraft',
  'startDocumentReview',
  'startExtractionTask',
  'startJobScoresTask',
  'startMessageSort',
  'startPeerCommentsTask',
  'startPeerLearningTask',
  'startReadingTask',
  'startResumeCoverage',
  'startResumeReadingTask',
  'startRuleTask',
  'startScoringTask',
  'startSearchIdeasTask',
  'startTextCheck',
]

void test('a step that asks for text outlives many restarts of the app', () => {
  for (const step of asksForText) {
    assert.ok(retriesOf(step).length > 0, step + ' is no longer called')
    assert.deepEqual([...new Set(retriesOf(step))], [10], step)
  }
})

void test('only local storage steps and questions may be attempted more than three times', () => {
  const excessive = calls.filter(
    (c) => ![...localStorageSteps, ...asksForText].includes(c.step) && (c.retries ?? Infinity) > 2,
  )
  assert.deepEqual(
    excessive.map((c) => c.where + ' ' + c.step),
    [],
  )
})
