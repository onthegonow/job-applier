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
