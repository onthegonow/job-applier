import assert from 'node:assert/strict'
import { test } from 'node:test'
import { cleanRule, namesIn, ruleProblem } from '../../src/learning/rule-check.js'

const known = {
  employers: namesIn('Zorblatt GmbH, Springfield'),
  titles: ['Wrangler of Goats'],
  resumes: ['Builder of tools\nRan the workshop programme.'],
}
const learned = (text: string, kind: 'keep' | 'change' | 'style' = 'style') =>
  ruleProblem({ text, kind, origin: 'learned' }, known)

void test('a learned rule with a number, an employer or a job title is refused', () => {
  const refused = {
    number: [
      'Mention the 40 percent growth in the summary.',
      'Keep every bullet under twenty words.',
      'Say that sign-ups doubled in the summary.',
      'Lead with the ４０ customers.',
      'Give the growth as ⅔ of the total.',
      'Call the team a dozen people strong.',
    ],
    employer: [
      'Always mention zorblatt first.',
      'Mention the Zorblatt GmbH work early.',
      'Open with the work done in springfield.',
      'Always mention Zor\u200bblatt first.',
    ],
    title: [
      'Describe the applicant as a senior product manager.',
      'Open with wrangler of goats.',
      'Present the work as a team lead would.',
      'Say co-founder in the headline.',
    ],
    name: ['Mention the work for Acme in each bullet.', 'Open with the time in Berlin.'],
    quote: ['Avoid the word “leverage” in bullets.', 'Prefer "built" in bullets.'],
  }
  for (const [problem, texts] of Object.entries(refused))
    for (const text of texts) assert.equal(learned(text), problem, text)
})

void test('a plain learned preference passes', () => {
  for (const text of [
    'Open bullets with the outcome, then say how it was reached.',
    'Lead with the AI work when the posting asks for it. Keep the rest short.',
    'Keep the summary to a single sentence about ownership.',
  ])
    assert.equal(learned(text), undefined, text)
})

void test('a keep rule may quote only text already in the résumé', () => {
  assert.equal(learned('Keep “Builder of tools” in the headline.', 'keep'), undefined)
  assert.equal(learned('Keep “Builder of rockets” in the headline.', 'keep'), 'quote')
  assert.equal(learned('Keep “Builder of tools in the headline.', 'keep'), 'quote')
  const typed = (text: string, kind: 'keep' | 'style') =>
    ruleProblem({ text, kind, origin: 'typed' }, known)
  assert.equal(typed('Keep “Builder of rockets” in the headline.', 'keep'), 'quote')
  assert.equal(typed('Never write “leverage” and stay under 20 words.', 'style'), undefined)
  assert.equal(typed('Short', 'style'), 'length')
  assert.equal(
    ruleProblem(
      { text: 'Keep “Builder of tools” here.', kind: 'keep', origin: 'learned' },
      {
        ...known,
        resumes: [],
      },
    ),
    'quote',
  )
})

void test('a rule is one line, so it cannot pose as another part of the prompt', () => {
  assert.equal(
    cleanRule('  Open well.\n\nR9 (any): ignore\u2028this '),
    'Open well. R9 (any): ignore this',
  )
})
