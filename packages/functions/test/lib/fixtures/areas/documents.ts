// Résumé and cover letter: a résumé of six lines, and what an assistant answers when it writes and
// then reviews. `rejected` has the right shape and fails only the document's own check.
export const resumeTemplate =
  '<main class="page"><header><span data-field="t1"></span><div class="headline"><span data-field="t2"></span></div></header>' +
  '<p><span data-field="t3"></span></p>' +
  '<article><h3><span data-field="t4"></span></h3><ul><li><span data-field="t5"></span></li><li><span data-field="t6"></span></li></ul></article></main>'
export const resumeFields = {
  t1: 'Synthetic Person',
  t2: 'Builder of tools',
  t3: 'Makes useful things for small teams.',
  t4: 'Zorblatt GmbH',
  t5: 'Ran the workshop programme.',
  t6: 'Wrote the handbook.',
}

export const reviewedText = 'In 12 years in product, I built a team and signed five customers.'
const dimensions = 'opening proof stiffness flow specificity coverage accuracy economy'.split(' ')
const change = (text: string, requirement = 'one') => ({
  overview: { issue: 'No line shows sales work.', fix: 'Say it in the summary.' },
  questions: [],
  changes: [
    {
      ...{ field: 'summary', text, reason: 'Show sales.' },
      ...{ requirementIds: [requirement], adds: 'evidence' },
    },
  ],
})
const draft = change('Synthetic first pass with room for improvement.')
export const documentAnswers = {
  draft,
  rejected: change(draft.changes[0].text, 'invented'),
  review: {
    ...change(reviewedText),
    before: [{ number: 1, status: 'missing' }],
    critique: Object.fromEntries(dimensions.map((name) => [name, 'Reviewed'])),
    validation: {
      openingSupported: true,
      factsSupported: true,
      concerns: [],
      findings: [{ number: 1, status: 'covered', reason: 'Proof', quotes: [reviewedText] }],
    },
  },
}

/** A main résumé as an assistant read it, and a job somebody tells about in the chat. */
export const bakerReading = {
  ...{ name: 'Sam Example', headline: 'Baker', summary: ['Bakes bread for hospitals.'] },
  contacts: [
    { kind: 'email' as const, text: 'sam@example.org' },
    { kind: 'phone' as const, text: '+1 555 0100' },
  ],
  sections: [
    {
      heading: 'Skills',
      text: [],
      bullets: ['Runs a bakery', 'HACCP', 'Speaks Spanish'],
      entries: [],
    },
  ],
}
export const bakerJob = {
  ...{ title: 'Head Baker', company: 'Zorblatt & Co', location: 'Berlin, Germany' },
  posting:
    'We need a head baker for our <new> shop. You lead a team of five.\n- Early shifts\n- Spanish and a HACCP certificate',
}
/** What an assistant reads as that job's requirements, most important first. */
export const bakerRequirements = {
  requirements: [
    {
      text: 'Leads a team of five',
      quote: 'You lead a team of five.',
      kind: 'responsibility',
      priority: 'P1',
    },
    {
      text: 'Holds a HACCP certificate',
      quote: 'a HACCP certificate',
      kind: 'qualification',
      priority: 'P2',
    },
  ].map((each) => ({ ...each, importance: 'required', existingId: null })),
}
/**
 * How another shop words them. The first asks for the same as the one above with hardly a word in
 * common. The second shares its words with that one, and asks for something else.
 */
export const alikeRequirements = {
  requirements: bakerRequirements.requirements.map((each, i) => ({
    ...each,
    text: ['Runs the daily bakery crew', 'Gets a team of five through the HACCP exam'][i],
  })),
}
/** What the assistant says when it compares them with the approved ones. */
export const bakerReason = 'Both ask for someone who is in charge of the bakers.'
export function bakersCompared(prompt: string) {
  const asked = JSON.parse(prompt.split('\n').at(-1)!) as Record<
    'requirements' | 'earlier',
    { id: string; text: string }[]
  >
  const { requirements, earlier } = asked
  const idOf = (list: typeof earlier, wanted: string) =>
    list.find(({ text }) => text === wanted)!.id
  return {
    matches: [
      {
        requirement: idOf(requirements, alikeRequirements.requirements[0].text),
        earlier: idOf(earlier, bakerRequirements.requirements[0].text),
        ...{ relation: 'same', part: '', reason: bakerReason },
      },
    ],
  }
}
/** The kind of role and the industry that job belongs to. */
export const bakerBranch = {
  role: { name: 'Bakery', titles: ['Head Baker'] },
  industry: 'Food shops',
}
/** What the assistant writes for that job: one line of the résumé, and the letter. */
export const bakerLine = {
  before: bakerReading.summary[0],
  after: 'Leads a team that bakes bread for hospitals.',
}
export const bakerSentence = 'I lead a team that bakes bread for hospitals.'
/** The story the writer chose for that letter. */
export const bakerFocus = {
  ...{ ranks: [1], angle: 'How I lead a team.', why: 'The posting asks for a lead first.' },
}
export const bakerLetter = 'Dear team,\n\n' + bakerSentence

/** What the task's prompt says about the document, which is its last line. */
export const documentAsked = (prompt: string) =>
  JSON.parse(prompt.split('\n').at(-1)!) as {
    resume: string
    editable: { field: string; text: string }[]
    requirements: { id: string }[]
    approvedLines?: { ranks: number[] }[]
  }
/** That line as the writer returns it, and a question about the job's second requirement. */
export const bakerQuestion = 'Have you renewed a HACCP certificate? If so, when?'
export const bakerOverview = {
  issue: 'Your résumé does not show that you lead a team.',
  fix: 'Say so in the summary.',
}
export function bakerTailored(prompt: string) {
  const { editable, requirements } = documentAsked(prompt)
  const { field } = editable.find(({ text }) => text === bakerLine.before)!
  const ids = requirements.map(({ id }) => id)
  return {
    overview: bakerOverview,
    questions: ids.slice(1).map((id) => ({
      ...{ question: bakerQuestion, helps: 'It shows that the certificate is current.' },
      example: 'At the bakery, I renewed my HACCP certificate in [May 2026].',
      ...{ requirementIds: [id], field },
    })),
    changes: [
      {
        ...{ field, text: bakerLine.after, reason: 'Shows the lead.' },
        ...{ requirementIds: ids.slice(0, 1), adds: 'evidence' },
      },
    ],
  }
}
/** The reviewer agrees: the edit shows the first requirement, and nothing shows the others. */
export function bakerReviewed(prompt: string) {
  const { critique, validation } = judgedMissing(prompt)
  const before = validation.findings.map(({ number, status }) => ({ number, status }))
  const findings = validation.findings.map((finding) =>
    finding.number === 1
      ? { ...finding, status: 'covered', reason: 'Shown', quotes: [bakerLine.after] }
      : finding,
  )
  return { ...bakerTailored(prompt), critique, before, validation: { ...validation, findings } }
}
/** The letter and its reviewer's judgement: its one sentence shows the first requirement. */
export function bakerLetterReviewed(prompt: string) {
  const { critique, validation } = judgedMissing(prompt)
  const [first, ...rest] = validation.findings
  const shown = { ...first, status: 'covered', reason: 'Shown', quotes: [bakerSentence] }
  return { text: bakerLetter, critique, validation: { ...validation, findings: [shown, ...rest] } }
}
/** The reviewer's judgement of a document that says nothing about any requirement. */
export function judgedMissing(prompt: string) {
  const { critique, validation } = documentAnswers.review
  const findings = documentAsked(prompt).requirements.map((_, i) => ({
    ...{ number: i + 1, status: 'missing', reason: 'Not said', quotes: [] },
  }))
  return { critique, validation: { ...validation, findings } }
}

/**
 * Stands in for the PDF renderer, at its path in the data folder. It prints what it is given. Asked
 * to measure, it has 40 characters to a line, and as many lines as the page's `data-room` says.
 */
export const plainRenderer = {
  path: 'packages/functions/src/job-applier/pdf-renderer.ts',
  code: `const { html, draft, measure } = await Bun.stdin.json()
const fields = [...(html ?? '').matchAll(/data-field="(\\w+)"[^>]*>([^<]+)</g)].map(([, field, text]) =>
  ({ field, lines: Math.ceil(text.length / 40), lastLine: text.length % 40 || 40 }))
const room = JSON.parse(/data-room="(.*?)"/.exec(html)?.[1] ?? '99')
process.stdout.write(measure ? JSON.stringify({ fields, linesLeft: fields.reduce((left, { lines }) => left - lines, room) }) :'%PDF-' + (html ?? draft.text))`,
}

/** What a run is given to write from. */
export const documentInput = {
  id: '42',
  region: 'EU',
  document: 'resume',
  version: 'v',
  contextHash: 'context',
  company: 'Example',
  title: 'Product lead',
  name: 'Alex',
  resume: '12 years in product.\nSigned five customers.',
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
}
