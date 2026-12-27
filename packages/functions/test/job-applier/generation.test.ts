import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  acceptDraft,
  acceptReview,
  draftTask,
  reviewTask,
} from '../../src/job-applier/document-model.js'
import { digest } from '../../src/job-applier/storage.js'
import { DocumentContext } from '../../src/job-applier/outline.schemas.js'

type Turn = Pick<ReturnType<typeof draftTask>, 'prompt' | 'effort'>
type Answer = (turn: Turn) => Promise<unknown>
type Draft = ReturnType<typeof acceptDraft>
const writeDocument = async (data: Parameters<typeof draftTask>[0], call: Answer, rules?: string) =>
  acceptDraft(data, await call(draftTask(data, rules)))
const reviewAndAmend = async (data: Draft, call: Answer, rules?: string) =>
  acceptReview(data, await call(reviewTask(data, rules)))

const evidence = 'Signed five customers.'
const résumé = '12 years in product.\n' + evidence
const first = 'In 12 years in product, I built a team and signed five customers.'
function source(document: 'resume' | 'letter') {
  return DocumentContext.parse({
    id: '42',
    region: 'EU',
    document,
    version: 'v',
    contextHash: 'context',
    company: 'Example',
    title: 'Product lead',
    name: 'Alex',
    resume: résumé,
    description: 'Manage B2B software.',
    profileFacts: [],
    companyInfo: '',
    sections: [],
    years: '12',
    source: 'source',
    sourceHash: 'archive',
    notes: '',
    requirements: [
      {
        id: 'one',
        text: 'Sell B2B',
        quote: 'Sell B2B',
        importance: 'required',
        kind: 'qualification',
        rank: 1,
      },
    ],
    editable: [{ field: 'summary', text: '12 years in product.' }],
    lines: ['summary', 'sales'],
  })
}
function review(quote: string) {
  return {
    critique: Object.fromEntries(
      [
        'opening',
        'proof',
        'stiffness',
        'flow',
        'specificity',
        'coverage',
        'accuracy',
        'economy',
      ].map((k) => [k, 'Reviewed']),
    ),
    validation: {
      openingSupported: true,
      factsSupported: true,
      concerns: [],
      findings: [{ number: 1, status: 'covered', reason: 'Proof', quotes: [quote] }],
    },
  }
}
for (const type of ['resume', 'letter'] as const) {
  void test(
    type + ' uses one writer and one reviewer who amends and cites final wording',
    async () => {
      const inputs = source(type)
      if (type === 'letter') inputs.voiceReference = 'Here is how I sound.'
      const turns: Turn[] = []
      const call = async (turn: Turn) => {
        turns.push(turn)
        const amended = turns.length === 2
        const text = amended ? first : 'First pass with room for improvement.'
        const output =
          type === 'letter'
            ? { text: 'Dear team,\n\n' + text }
            : {
                changes: [
                  {
                    field: 'summary',
                    text,
                    reason: 'Show enterprise sales.',
                    requirementIds: ['one'],
                  },
                ],
              }
        return amended ? { ...output, ...review(first) } : output
      }
      const written = await writeDocument(inputs, call)
      const result = await reviewAndAmend(written, call)
      assert.deepEqual(
        turns.map((t) => t.effort),
        ['medium', 'high'],
      )
      for (const turn of turns) {
        const payload = JSON.parse(turn.prompt.split('\n').at(-1)!)
        assert.equal(payload.voiceReference, inputs.voiceReference)
        assert.equal(payload.description, inputs.description)
        assert.deepEqual(payload.requirements, inputs.requirements)
        assert.equal(payload.resume, inputs.resume)
        if (type === 'letter') assert.match(turn.prompt, /writing sample only/)
        else assert.doesNotMatch(turn.prompt, /Founder/)
      }
      if (type === 'letter') assert.match(turns[1].prompt, /abrupt jump/)
      assert.match(turns[1].prompt, /First pass/)
      assert.ok(result.eligible)
      assert.equal(
        result.text,
        type === 'letter' ? 'Dear team,\n\n' + first : first + '\n' + evidence,
      )
      assert.equal(Object.keys(result.critique).length, 8)
    },
  )
}
// Digests of the prompts before rules existed. The résumé ones lack only the headline sentence.
const before = {
  resume: [
    '68ae3afe106719393f90b2c552f95d2caf30e0672b9386b4265b11b8114f678a',
    'c92e50cd772beb723662e1d142fe96265ecfbfa6ad6f33d5841a9985cf958648',
  ],
  letter: [
    '09d13a58234681bfde7c7e651b425f483e341871e28a418a5862da7ef2cc9b16',
    '33bea49df50222765ab2371edd9f1e1c8973e1201ac97f0ea5011976dcaf0489',
  ],
}
void test('without rules each prompt is the old one, and rules add one block to a résumé', async () => {
  async function prompts(type: 'resume' | 'letter', preferences?: string) {
    const turns: Turn[] = []
    const answer = type === 'letter' ? { text: 'Dear team,\n\n' + first } : { changes: [] }
    const call = async (turn: Turn) => {
      turns.push(turn)
      return turns.length === 2 ? { ...answer, ...review(evidence) } : answer
    }
    const written = await writeDocument(source(type), call, preferences)
    // The synthetic letter does not quote the evidence, so only its prompt matters here.
    await reviewAndAmend(written, call, preferences).catch(() => {})
    return turns
  }
  for (const type of ['resume', 'letter'] as const)
    assert.deepEqual(
      (await prompts(type)).map((turn) => digest(turn.prompt)),
      before[type],
    )
  const block = 'Preferences\nR1 (bullet, style): Open with the outcome.'
  const plain = await prompts('resume')
  for (const [i, turn] of (await prompts('resume', block)).entries()) {
    assert.equal(turn.prompt.replace('\n' + block, ''), plain[i].prompt)
  }
})
void test('a two-sentence opening can lead with the work before naming verified years', async () => {
  const text =
    'Dear team,\n\nI built our sales team and signed five customers. That was my first product launch in 12 years in software.'
  const data = await writeDocument(source('letter'), async () => ({ text }))
  const result = await reviewAndAmend(data, async () => ({
    text,
    ...review('signed five customers'),
  }))
  assert.ok(result.eligible)
  const rejected = review('signed five customers')
  rejected.validation.openingSupported = false
  assert.equal((await reviewAndAmend(data, async () => ({ text, ...rejected }))).eligible, false)
})
void test('a letter needs no years of experience when the résumé states none', async () => {
  const text = 'Dear team,\n\nI built our sales team and signed five customers.'
  const data = await writeDocument({ ...source('letter'), years: '' }, async () => ({ text }))
  const { eligible } = await reviewAndAmend(data, async ({ prompt }) => {
    assert.match(prompt, /State no number of years/)
    return { text, ...review('signed five customers') }
  })
  assert.ok(eligible)
})
void test('review cannot fill a letter with unverified years, a late opening, or unsupported facts', async () => {
  const data = await writeDocument(source('letter'), async () => ({ text: first }))
  for (const text of [
    'In 25 years I led a team. ' + evidence,
    'Hello. Thank you. ' + first + ' ' + evidence,
    'Dear team,\n\nA generic introduction.\n\n' + first + ' ' + evidence,
  ]) {
    const result = await reviewAndAmend(data, async () => ({ text, ...review(evidence) }))
    assert.equal(result.eligible, false)
  }
  const output = review(first)
  output.validation.factsSupported = false
  assert.equal(
    (await reviewAndAmend(data, async () => ({ text: first, ...output }))).eligible,
    false,
  )
})
void test('rejects review omissions and evidence invented or removed during revision', async () => {
  const data = await writeDocument(source('letter'), async () => ({ text: first + ' ' + evidence }))
  const output = review(evidence)
  await assert.rejects(
    reviewAndAmend(data, async () => ({ text: first, ...output })),
    /exact passages/,
  )
  output.validation.findings = []
  await assert.rejects(
    reviewAndAmend(data, async () => ({ text: first, ...output })),
    /exact passages/,
  )
})
void test('résumé writer and reviewer cannot modify contact fields or duplicate edits', async () => {
  const input = source('resume')
  const contact = { field: 'phone', text: 'no' }
  await assert.rejects(
    writeDocument(input, async () => ({ changes: [contact] })),
    /Invalid résumé field/,
  )
  const draft = await writeDocument(input, async () => ({ changes: [] }))
  for (const changes of [[contact], [...input.editable, ...input.editable]]) {
    await assert.rejects(
      reviewAndAmend(draft, async () => ({ changes, ...review(evidence) })),
      /Invalid résumé field/,
    )
  }
})

void test('review comments preserve the parent wording and cite only unique job requirements', async () => {
  const input = source('resume')
  const edit = {
    field: 'summary',
    text: first,
    reason: 'Connect the enterprise sales outcome to the role.',
    requirementIds: ['one'],
    original: 'Fabricated baseline',
  }
  const draft = await writeDocument(input, async () => ({ changes: [edit] }))
  const proposal = await reviewAndAmend(draft, async () => ({ ...review(first), changes: [edit] }))
  assert.equal(proposal.changes[0].original, input.editable[0].text)
  assert.deepEqual(proposal.changes[0].requirementIds, ['one'])
  assert.equal(proposal.changes[0].reason, edit.reason)
  for (const invalid of [
    { requirementIds: ['unknown'] },
    { requirementIds: ['one', 'one'] },
    { reason: undefined },
  ])
    await assert.rejects(
      reviewAndAmend(draft, async () => ({ ...review(first), changes: [{ ...edit, ...invalid }] })),
      /valid requirement references/,
    )
})

void test('inline follow-up questions and illustrative examples stay outside the printable text', async () => {
  const input = source('resume')
  const edit = {
    field: 'summary',
    text: first,
    requirementIds: ['one'],
    reason: 'Clarify the impact.',
    placeholder: 'Which outcome did you measure?',
    example: 'The pilot doubled conversion.',
  }
  const draft = await writeDocument(input, async () => ({ changes: [edit] }))
  const proposal = await reviewAndAmend(draft, async () => ({ ...review(first), changes: [edit] }))
  assert.equal(proposal.changes[0].placeholder, edit.placeholder)
  assert.equal(proposal.changes[0].example, edit.example)
  assert.equal(proposal.text, first + '\n' + evidence)
  await assert.rejects(
    writeDocument(input, async () => ({ changes: [{ ...edit, text: first + ' [add KPI]' }] })),
    /review comments only/,
  )
})
