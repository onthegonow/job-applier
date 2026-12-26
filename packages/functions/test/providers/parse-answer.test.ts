import assert from 'node:assert/strict'
import { test } from 'node:test'
import { z } from 'zod'
import { parseAnswer } from '../../src/providers/parse-answer.js'

const unreliable: [string, z.ZodType<unknown>][] = [
  [
    'a transform that throws',
    z.string().transform((value) => {
      throw new Error(`could not read ${value}`)
    }),
  ],
  ['an async refinement', z.string().refine(async () => true)],
]

for (const [label, schema] of unreliable) {
  void test(`${label} is invalid output and the answer is not quoted`, () => {
    const parsed = parseAnswer('"private-value"', schema)
    assert.ok(!parsed.ok)
    assert.doesNotMatch(parsed.message, /private/)
  })
}

void test('a validation message names the field and never the keys an answer chose', () => {
  const schema = z.object({ scores: z.record(z.string(), z.number()) }).strict()
  const parsed = parseAnswer('{"scores":{"private-key":"private-value"},"private-extra":1}', schema)
  assert.ok(!parsed.ok)
  assert.match(parsed.message, /scores/)
  assert.match(parsed.message, /number/)
  assert.doesNotMatch(parsed.message, /private/)
})
