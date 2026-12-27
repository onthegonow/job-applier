import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { z } from 'zod'
import {
  Capability,
  ErrorCode,
  changesOutside,
  type TaskError,
} from '../../src/providers/contract.js'
import { nextStep, type NextStep } from '../../src/providers/policy.js'

type Row = [
  z.infer<typeof Capability>,
  z.infer<typeof ErrorCode>,
  TaskError['effects'],
  number,
  boolean,
  NextStep,
  number?,
]

const rows: Row[] = [
  ['text', 'timeout', 'none', 1, false, { do: 'retry', delayMs: 5000 }],
  ['text', 'interrupted', 'none', 2, false, { do: 'retry', delayMs: 30000 }],
  ['text', 'timeout', 'none', 3, false, { do: 'stop' }],
  ['text', 'invalid_output', 'none', 1, false, { do: 'repair' }],
  ['text', 'invalid_output', 'none', 1, true, { do: 'stop' }],
  ['text', 'quota', 'none', 1, false, { do: 'pause', until: 9000 }, 9000],
  ['text', 'signed_out', 'none', 1, false, { do: 'pause', until: null }],
  ['browser.act', 'quota', 'none', 1, false, { do: 'pause', until: null }],
  ['browser.act', 'quota', 'possible', 1, false, { do: 'mark_uncertain' }],
  ['browser.act', 'signed_out', 'possible', 1, false, { do: 'mark_uncertain' }],
  ['browser.act', 'timeout', 'none', 1, false, { do: 'ask_user' }],
  ['browser.act', 'invalid_output', 'possible', 1, false, { do: 'mark_uncertain' }],
  ['text', 'needs_user', 'none', 1, false, { do: 'ask_user' }],
  ['browser.read', 'unavailable', 'none', 1, false, { do: 'ask_user' }],
  ['browser.act', 'cancelled', 'none', 1, false, { do: 'stop' }],
  ['browser.act', 'cancelled', 'possible', 1, false, { do: 'mark_uncertain' }],
  ['text', 'timeout', 'possible', 1, false, { do: 'mark_uncertain' }],
  ['text', 'interrupted', 'possible', 1, false, { do: 'mark_uncertain' }],
  ['text', 'invalid_output', 'possible', 1, false, { do: 'mark_uncertain' }],
  ['text', 'cancelled', 'possible', 1, false, { do: 'mark_uncertain' }],
  ['browser.read', 'timeout', 'possible', 1, false, { do: 'mark_uncertain' }],
  ['lead.wake', 'timeout', 'possible', 1, false, { do: 'retry', delayMs: 5000 }],
]

for (const [capability, code, effects, attempt, repaired, expected, resumeAt] of rows) {
  void test(`${capability} ${code}, effects ${effects}, attempt ${attempt}, repaired ${repaired}`, () => {
    const error: TaskError = { code, message: 'synthetic', effects, resumeAt }
    assert.deepEqual(nextStep(error, { capability, attempt, repaired }), expected)
  })
}

const outside = [
  'browser.act',
  'connector.gmail.send',
  'connector.calendar.write',
  'connector.sheets.write',
] as const

void test('only browser actions, a mail send and connector writes change things outside', () => {
  assert.deepEqual(Capability.options.filter(changesOutside).sort(), [...outside].sort())
})

void test('work that changes something outside is never retried or repaired', () => {
  for (const capability of outside)
    for (const code of ErrorCode.options)
      for (const effects of ['none', 'possible'] as const)
        for (const attempt of [1, 2, 3])
          for (const repaired of [false, true]) {
            const step = nextStep(
              { code, message: 'synthetic', effects },
              { capability, attempt, repaired },
            )
            assert.ok(
              step.do !== 'retry' && step.do !== 'repair',
              `${capability} ${code} ${effects} gave ${step.do}`,
            )
          }
})

void test('an unknown outcome of outside work is marked uncertain', () => {
  for (const capability of outside)
    for (const effects of ['none', 'possible'] as const)
      assert.deepEqual(
        nextStep(
          { code: 'unknown_outcome', message: 'synthetic', effects },
          { capability, attempt: 1, repaired: false },
        ),
        { do: 'mark_uncertain' },
      )
})
