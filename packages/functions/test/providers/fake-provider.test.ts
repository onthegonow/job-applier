import assert from 'node:assert/strict'
import { test } from 'node:test'
import { z } from 'zod'
import { parseAnswer } from '../../src/providers/parse-answer.js'
import { contractCases } from './contract-cases.js'
import { fakeProvider } from './fake-provider.js'

contractCases('fake', async (reply) => fakeProvider([reply]))

void test('the fake records each request and answers in script order', async () => {
  const provider = fakeProvider([{ answer: '1' }, { answer: '2' }])
  const request = {
    capability: 'text',
    prompt: 'synthetic',
    schema: z.number(),
    effort: 'medium',
    tools: [],
    deadlineMs: 1000,
    signal: new AbortController().signal,
  } as const
  const first = await provider.run({ ...request, taskId: 'first' })
  const second = await provider.run({ ...request, taskId: 'second' })
  assert.deepEqual([first.ok && first.value, second.ok && second.value], [1, 2])
  assert.deepEqual(
    provider.calls.map((call) => call.taskId),
    ['first', 'second'],
  )
})

void test('a validation message names the field and never the keys an answer chose', () => {
  const schema = z.object({ scores: z.record(z.string(), z.number()) }).strict()
  const parsed = parseAnswer('{"scores":{"private-key":"private-value"},"private-extra":1}', schema)
  assert.ok(!parsed.ok)
  assert.match(parsed.message, /scores/)
  assert.match(parsed.message, /number/)
  assert.doesNotMatch(parsed.message, /private/)
})
