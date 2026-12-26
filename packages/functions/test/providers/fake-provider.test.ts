import assert from 'node:assert/strict'
import { test } from 'node:test'
import { z } from 'zod'
import { parseAnswer } from '../../src/providers/parse-answer.js'
import { complete, contractCases } from './contract-cases.js'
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
  const first = await complete(provider, { ...request, taskId: 'first' })
  const second = await complete(provider, { ...request, taskId: 'second' })
  assert.deepEqual([first.ok && first.value, second.ok && second.value], [1, 2])
  assert.deepEqual(
    provider.calls.map((call) => call.taskId),
    ['first', 'second'],
  )
})

void test('the fake returns a scripted error unchanged', async () => {
  const signedOut = {
    code: 'signed_out',
    message: 'Sign in to continue.',
    effects: 'none',
  } as const
  const result = await complete(fakeProvider([{ error: signedOut }]), {
    taskId: 'scripted',
    capability: 'text',
    prompt: 'synthetic',
    schema: z.number(),
    effort: 'medium',
    tools: [],
    deadlineMs: 1000,
    signal: new AbortController().signal,
  })
  assert.ok(!result.ok)
  assert.deepEqual(result.error, signedOut)
})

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
  void test(`${label} is invalid output and the answer is not quoted`, async () => {
    const result = await complete(fakeProvider([{ answer: '"private-value"' }]), {
      taskId: 'unreliable',
      capability: 'text',
      prompt: 'synthetic',
      schema,
      effort: 'medium',
      tools: [],
      deadlineMs: 1000,
      signal: new AbortController().signal,
    })
    assert.ok(!result.ok)
    assert.equal(result.error.code, 'invalid_output')
    assert.doesNotMatch(result.error.message, /private/)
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
