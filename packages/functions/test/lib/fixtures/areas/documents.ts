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
  changes: [{ field: 'summary', text, reason: 'Show sales.', requirementIds: [requirement] }],
})
const draft = change('Synthetic first pass with room for improvement.')
export const documentAnswers = {
  draft,
  rejected: change(draft.changes[0].text, 'invented'),
  review: {
    ...change(reviewedText),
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
    { text: 'Leads a team of five', quote: 'You lead a team of five.', kind: 'responsibility' },
    { text: 'Holds a HACCP certificate', quote: 'a HACCP certificate', kind: 'qualification' },
  ].map((each) => ({ ...each, importance: 'required', existingId: null })),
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
export const bakerLetter = 'Dear team,\n\nI lead a team that bakes bread for hospitals.'

/** What the task's prompt says about the document, which is its last line. */
export const documentAsked = (prompt: string) =>
  JSON.parse(prompt.split('\n').at(-1)!) as {
    editable: { field: string; text: string }[]
    requirements: { id: string }[]
  }
/** The reviewer's judgement of a document that says nothing about any requirement. */
export function judgedMissing(prompt: string) {
  const { critique, validation } = documentAnswers.review
  const findings = documentAsked(prompt).requirements.map((_, i) => ({
    ...{ number: i + 1, status: 'missing', reason: 'Not said', quotes: [] },
  }))
  return { critique, validation: { ...validation, findings } }
}

/** Stands in for the PDF renderer, at its path in the data folder. It prints what it is given. */
export const plainRenderer = {
  path: 'packages/functions/src/job-applier/pdf-renderer.ts',
  code: `const { html, draft } = await Bun.stdin.json()
process.stdout.write('%PDF-' + (html ?? draft.text))`,
}
