import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  acceptDraft,
  acceptReview,
  draftTask,
  reviewTask,
} from '../../src/job-applier/document-model.js'
import { digest } from '../../src/job-applier/storage.js'
import { rankEdits, rankQuestions } from '../../src/job-applier/edit-impact.js'
import { DocumentContext, Proposal } from '../../src/job-applier/outline.schemas.js'
import { documentAnswers } from '../lib/fixtures/areas/documents.js'

type Turn = Pick<ReturnType<typeof draftTask>, 'prompt' | 'effort'>
type Answer = (turn: Turn) => Promise<unknown>
type Draft = ReturnType<typeof acceptDraft>
const writeDocument = async (data: Parameters<typeof draftTask>[0], call: Answer, rules?: string) =>
  acceptDraft(data, {
    ...(data.document === 'letter' && { focus }),
    ...((await call(draftTask(data, rules))) as object),
  })
const reviewAndAmend = async (data: Draft, call: Answer, rules?: string) =>
  acceptReview(data, await call(reviewTask(data, rules)))

const focus = { ranks: [1], angle: 'How I sold.', why: 'Sales come first in the posting.' }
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
/** A résumé answer with these edits, and nothing to ask. */
const answered = (...changes: object[]) => ({
  overview: { issue: 'No line shows sales.', fix: 'Say it in the summary.' },
  questions: [],
  changes,
})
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
            : answered({
                ...{ field: 'summary', text, reason: 'Show enterprise sales.' },
                ...{ requirementIds: ['one'], adds: 'evidence' },
              })
        if (!amended) return output
        const before = [{ number: 1, status: 'missing' }]
        return { ...output, ...review(first), ...(type === 'resume' && { before }) }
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
// Digests of the letter's prompts without rules and without an earlier letter.
const letterBefore = [
  '68d0cc7440a2fab732c7e4c1fb5b00c42c78a8d57ccc4efacb0e62580414f6a3',
  'a6199f3a48b8060d2f5c6050c86fcbd893d446ccc61cd495c5acf6222f30e130',
]
void test('the letter keeps its prompts, and rules add one block to a résumé', async () => {
  async function prompts(type: 'resume' | 'letter', preferences?: string) {
    const turns: Turn[] = []
    const answer = type === 'letter' ? { text: 'Dear team,\n\n' + first } : answered()
    const call = async (turn: Turn) => {
      turns.push(turn)
      return turns.length === 2 ? { ...answer, ...review(evidence) } : answer
    }
    const written = await writeDocument(source(type), call, preferences)
    // The synthetic answers do not fit the evidence, so only the prompts matter here.
    await reviewAndAmend(written, call, preferences).catch(() => {})
    return turns
  }
  assert.deepEqual(
    (await prompts('letter')).map((turn) => digest(turn.prompt)),
    letterBefore,
  )
  const postedFor = 'Example only posted this job.'
  for (const type of ['letter', 'resume'] as const)
    assert.match(
      draftTask({ ...source(type), postedFor }).prompt,
      /^Example only posted this job\. This outranks every other rule/m,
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
void test('a letter adapts the earlier one with the fewest changes, around the story chosen first', async () => {
  const from = 'Sales lead, Quux Works'
  const text = 'Dear Quux team,\n\nI built a team and signed five customers.'
  const given = { ...source('letter'), baseLetter: { text, from } }
  const adapted = text.replace('Quux', 'Example')
  const accept = (data: typeof given) => async (turn: Turn) => {
    const { baseLetter } = JSON.parse(turn.prompt.split('\n').at(-1)!)
    assert.deepEqual(baseLetter, data.baseLetter)
    assert.match(turn.prompt, /This is an adaptation, not a new letter/)
    assert.match(turn.prompt, /No word about the other employer may remain/)
    assert.doesNotMatch(turn.prompt, /150–225|numeric years|Rewrite weak passages/)
    return { text: adapted, ...review('signed five customers') }
  }
  const written = await writeDocument(given, accept(given))
  const result = Proposal.parse(
    await reviewAndAmend(written, async (turn) => {
      assert.match(turn.prompt, /put the wording of baseLetter back/)
      assert.deepEqual(JSON.parse(turn.prompt.split('\n').at(-1)!).focus, focus)
      return accept(given)(turn)
    }),
  )
  assert.deepEqual([result.eligible, result.focus, result.basedOn], [true, focus, from])
  // The same text without an earlier letter still has to give the years.
  const fresh = await writeDocument(source('letter'), async () => ({ text: adapted }))
  const answer = { text: adapted, ...review('signed five customers') }
  assert.equal((await reviewAndAmend(fresh, async () => answer)).eligible, false)

  const { prompt, schema } = draftTask(source('letter'))
  assert.match(prompt, /First decide which story/)
  assert.ok(schema.safeParse({ text: adapted, focus }).success)
  assert.ok(!schema.safeParse({ text: adapted }).success)
  assert.ok(!schema.safeParse({ text: adapted, focus: { ...focus, ranks: [2] } }).success)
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
const edit = {
  ...{ field: 'summary', text: first, reason: 'Connect the sales outcome to the role.' },
  ...{ requirementIds: ['one'], adds: 'evidence' },
}
const question = {
  ...{ question: 'Have you sold to banks? If so, what did you sign?', helps: 'Shows the market.' },
  example: 'I signed [3] banks.',
  ...{ requirementIds: ['one'], field: 'summary' },
}
const missing = { before: [{ number: 1, status: 'missing' }] }

void test('a résumé answer names only known lines, requirements and parts', async () => {
  const input = source('resume')
  const draft = await writeDocument(input, async () => answered())
  const long = Array.from({ length: 6 }, () => edit)
  for (const [wrong, about] of [
    [answered({ ...edit, field: 'phone' }), /Invalid résumé field/],
    [answered(edit, edit), /Invalid résumé field/],
    [answered({ ...edit, text: first + ' [add KPI]' }), /in a question, never in the text/],
    [answered({ ...edit, requirementIds: ['unknown'] }), /valid requirement references/],
    [answered({ ...edit, requirementIds: ['one', 'one'] }), /valid requirement references/],
    [answered({ ...edit, reason: undefined }), /reason/],
    // A gap is asked about, and no longer left in the line.
    [answered({ ...edit, placeholder: 'Which outcome?', example: 'Doubled it.' }), /placeholder/],
    [answered(...long), /changes/],
    [{ ...answered(), questions: Array(4).fill(question) }, /questions/],
    [{ ...answered(), questions: [{ ...question, field: 'phone' }] }, /editable field/],
    [{ ...answered(), questions: [{ ...question, requirementIds: ['two'] }] }, /valid requirement/],
  ] as const) {
    await assert.rejects(
      writeDocument(input, async () => wrong),
      about,
    )
    assert.equal(draftTask(input).schema.safeParse(wrong).success, false)
    const reviewed = { ...wrong, ...review(first), ...missing }
    assert.equal(reviewTask(draft).schema.safeParse(reviewed).success, false)
  }
  assert.ok(draftTask(input).schema.safeParse(answered(edit)).success)
  // Wording from another résumé stays under its employer, and says where it is from.
  const line = { id: 'A1', text: first, requirements: ['Sells'], ranks: [], from: 'Seller, Ex' }
  const given = (field: string) => ({ ...input, approvedLines: [{ ...line, fields: [field] }] })
  await assert.rejects(
    writeDocument(given('sales'), async () => answered(edit)),
    /stays under the employer/,
  )
  // Instead of a draft it may ask for the résumé of a line that was supplied, and only once.
  const takes = (data: Parameters<typeof draftTask>[0], ...lookUp: string[]) =>
    draftTask(data).schema.safeParse({ lookUp }).success
  const placed = { ...given('summary'), lookedUp: [] }
  assert.deepEqual(
    [takes(given('summary'), 'A1'), takes(given('summary'), 'A2'), takes(given('summary'))],
    [true, false, false],
  )
  assert.deepEqual([takes(input, 'A1'), takes(placed, 'A1')], [false, false])
  assert.match(draftTask(placed).prompt, /not saved any more/)
  assert.doesNotMatch(draftTask(input).prompt, /lookUp|lookedUp/)
  const reused = await writeDocument(given('summary'), async () => answered(edit))
  assert.equal(reused.changes[0].approvedFor, line.from)
  // An adaptation says so, and names only a line that was supplied and may go there.
  const adapt = (basedOn: string) => answered({ ...edit, text: 'Sold to five.', basedOn })
  const { changes } = await writeDocument(given('summary'), async () => adapt('A1'))
  assert.deepEqual(changes[0].adaptedFrom, { text: first, from: line.from })
  assert.equal(changes[0].approvedFor, undefined)
  await assert.rejects(
    writeDocument(given('summary'), async () => adapt('A2')),
    /line that was supplied/,
  )
  await assert.rejects(
    writeDocument(given('sales'), async () => adapt('A1')),
    /stays under the employer/,
  )
  assert.ok(reviewTask(reused).prompt.includes(line.from), 'the reviewer sees the same lines')
  const refused = { ...input, approvedLines: [{ ...line, fields: ['summary'], notFor: [1] }] }
  await assert.rejects(
    writeDocument(refused, async () => answered(edit)),
    /does not show that/,
  )
})

void test('a letter says which of its sentences were approved before, by their exact words', async () => {
  const from = 'Seller, Ex'
  const line = { id: 'A1', text: first, requirements: ['Sells'], ranks: [1], fields: [], from }
  const given = { ...source('letter'), approvedLines: [line] }
  const reused = async (text: string) => {
    const written = await writeDocument(given, async () => ({ text }))
    assert.ok(reviewTask(written).prompt.includes(line.from), 'the reviewer sees them too')
    const accepted = await reviewAndAmend(written, async () => ({ text, ...review(first) }))
    return Proposal.parse(accepted).reused
  }
  assert.deepEqual(await reused('Dear team,\n\n' + first + ' I sell.'), [
    { text: first, from: line.from },
  ])
  assert.deepEqual(await reused('Dear team,\n\nToday: ' + first), [])

  const written = await writeDocument(given, async () => ({ text: first }))
  const review_ = (adapted: object[]) =>
    reviewAndAmend(written, async () => ({
      ...{ text: first + ' I also sold to five shops.', ...review(first), adapted },
    }))
  const sentence = 'I also sold to five shops.'
  const result = Proposal.parse(await review_([{ text: sentence, line: 'A1' }]))
  assert.deepEqual(result.adapted, [{ text: sentence, from, earlier: line.text }])
  await assert.rejects(review_([{ text: 'Not there at all.', line: 'A1' }]), /as it stands/)
})

void test('a reviewed résumé says what each edit does, by the reviewer’s judgement', async () => {
  const input = source('resume')
  const accept = async (
    answer: object,
    given: Pick<Draft, 'assessment' | 'settled' | 'page'> = {},
    before: object[] = missing.before,
  ) =>
    reviewAndAmend(
      { ...(await writeDocument(input, async () => answered())), ...given },
      async () => ({ ...answer, ...review(first), before }),
    )
  const same = { ...edit, text: input.editable[0].text }
  const asking = { ...answered(edit), questions: [question] }
  const { changes, questions, overview } = Proposal.parse(await accept(asking))
  assert.deepEqual(overview, asking.overview)
  assert.equal(changes[0].original, input.editable[0].text)
  assert.deepEqual(changes[0].impact, {
    ...{ level: 'high', requirementId: 'one', before: 'missing', after: 'covered', moves: true },
    more: 0,
  })
  // The résumé shows it in full now, so there is nothing left to ask.
  assert.deepEqual(questions, [])

  // The saved opinion stands until the reviewer gives a reason against it.
  const assessment = [{ number: 1, status: 'covered' as const, reason: '', quotes: [evidence] }]
  const impact = async (before: object) => {
    const [change] = (await accept(answered(edit), { assessment }, [before])).changes
    return 'impact' in change ? change.impact : undefined
  }
  assert.equal(await impact({ number: 1, status: 'partial' }), null)
  const corrected = { number: 1, status: 'partial', reason: 'It names no company.' }
  assert.equal((await impact(corrected))?.level, 'medium')
  // A line they decided on changes only when that closes a gap. Else it keeps their wording.
  const settled = [edit.field]
  assert.equal((await accept(answered(edit), { settled })).changes.length, 1)
  const reworded = await accept(answered(edit), { settled, assessment }, [
    { number: 1, status: 'partial' },
  ])
  assert.deepEqual([reworded.changes, reworded.text], [[], input.resume])
  // On a page that is too full, a shorter line of theirs is offered all the same.
  const page = { linesLeft: -1, fields: [] }
  const shorter = { ...edit, text: 'Years in product.' }
  const trim = { ...answered(shorter), ...missing }
  for (const [given, count] of [
    [{ settled, page }, 1],
    [{ settled, page: { ...page, linesLeft: 0 } }, 0],
  ] as const) {
    const written = { ...(await writeDocument(input, async () => answered())), ...given }
    const { changes } = await reviewAndAmend({ ...written, settled }, async () => ({
      ...{ ...review(evidence), ...trim },
    }))
    assert.equal(changes.length, count)
  }
  await assert.rejects(accept(answered(edit), {}, []), /every requirement once/)
  // An edit that changes nothing is dropped.
  const plain = { ...answered(same), ...review(evidence), ...missing }
  const nothing = await reviewAndAmend(
    await writeDocument(input, async () => answered()),
    async () => plain,
  )
  assert.deepEqual(nothing.changes, [])
})

void test('edits are ranked by gaps closed, then by sentences, and each gap counts once', () => {
  const importances = ['required', 'preferred', 'required', 'required', 'required'] as const
  const requirements = importances.map((importance, i) => ({
    ...{ id: 'r' + (i + 1), text: 'Requirement', quote: 'Requirement', importance },
    kind: 'qualification' as const,
  }))
  const text = ['Leads', 'Sells', 'Plans', 'Writes', 'Bakes'].join('\n')
  const lines = ['a', 'b', 'c', 'd', 'e']
  const finding = (number: number, status: 'covered' | 'partial', ...quotes: string[]) => ({
    ...{ number, status, reason: 'Shown', quotes },
  })
  const edits = [
    // Closes as much as the second one, for a higher requirement, but in more sentences.
    { field: 'a', text: 'Leads. Again.', requirementIds: ['r1'], adds: 'evidence' as const },
    { field: 'b', text: 'Sells', requirementIds: ['r2'], adds: 'evidence' as const },
    { field: 'c', text: 'Plans', requirementIds: ['r3', 'r4'], adds: 'evidence' as const },
    // Cites what the third one is credited with, and holds no proof of its own.
    { field: 'd', text: 'Writes', requirementIds: ['r3'], adds: 'evidence' as const },
    { field: 'e', text: 'Bakes', requirementIds: ['r5'], adds: 'evidence' as const },
  ]
  const ranked = rankEdits(edits, {
    ...{ requirements, lines, text },
    before: ['missing', 'missing', 'missing', 'partial', 'partial'],
    after: [
      finding(1, 'covered', 'Leads'),
      finding(2, 'covered', 'Sells'),
      finding(3, 'covered', 'Plans'),
      finding(4, 'covered', 'Plans'),
      finding(5, 'partial', 'Bakes'),
    ],
  })
  assert.deepEqual(
    ranked.map(({ field, impact }) => [field, impact?.level, impact?.requirementId, impact?.moves]),
    [
      ['c', 'high', 'r3', true],
      ['b', 'high', 'r2', true],
      ['a', 'high', 'r1', true],
      ['e', 'low', 'r5', false],
      ['d', undefined, undefined, undefined],
    ],
  )
  assert.equal(ranked[0].impact?.more, 1)
  const ask = (id: string) => ({ ...question, requirementIds: [id] })
  const after = [
    finding(1, 'partial'),
    finding(2, 'partial'),
    finding(3, 'covered'),
    finding(4, 'partial'),
    finding(5, 'partial'),
  ]
  const asked = rankQuestions([ask('r2'), ask('r3'), ask('r4'), ask('r1')], requirements, after, [
    'r4',
  ])
  // r3 is shown in full, and the person said no to r4.
  assert.deepEqual(
    asked.map(({ id, requirementIds }) => [id, requirementIds[0]]),
    [
      ['q1', 'r1'],
      ['q2', 'r2'],
    ],
  )
})

void test('older proposals still open, with a placeholder or an overview in one text', () => {
  const { critique, validation } = documentAnswers.review
  const old = {
    ...{ id: '42', document: 'resume', region: 'EU', version: 'v', contextHash: 'context' },
    ...{ source: 'source', text: résumé, critique, validation, eligible: true },
    changes: [
      {
        ...{ field: 'summary', text: first, reason: 'Clarify.', requirementIds: ['one'] },
        ...{ original: 'Before', placeholder: 'Which outcome?', example: 'Doubled it.' },
      },
    ],
  }
  const { overview, questions, changes } = Proposal.parse(old)
  assert.deepEqual([overview, questions, changes[0].impact], [undefined, undefined, undefined])
  assert.equal(changes[0].placeholder, 'Which outcome?')
  assert.equal(Proposal.parse({ ...old, overview: 'A fair fit.' }).overview, 'A fair fit.')
})
