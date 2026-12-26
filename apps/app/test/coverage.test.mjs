import test from 'node:test'
import assert from 'node:assert/strict'
import coverage from '../src/lib/coverage.js'
import { collect, extract } from '../../../packages/functions/src/job-applier/extract.js'
const { analyze } = coverage
const heading = (text) => ({ text, list: false })
const bullet = (text) => ({ text, list: true })
const match = (req, text) => analyze([bullet(req)], text)[0]
const managed = 'Have directly managed at least 2 Product Managers.'
const squads = 'Have owned product delivery across multiple squads or product areas.'
const evidence =
  'I directly managed and coached two product managers while leading three products across two engineering teams.'

void test('qualification lists are distinct from duties, perks and preferred criteria', () => {
  const result = extract([
    heading('Responsibilities'),
    bullet('Ship software.'),
    heading('What we’re looking for'),
    heading('You may be a strong fit if you:'),
    bullet(managed),
    bullet(squads),
    bullet(managed),
    heading('We’ll be especially excited if you'),
    bullet('Experience leading a startup.'),
    heading('Why join?'),
    bullet('Benefits'),
  ])
  assert.deepEqual(
    result.map((r) => [r.number, r.group, r.text]),
    [
      [1, 'core', managed],
      [2, 'core', squads],
      [3, 'preferred', 'Experience leading a startup.'],
    ],
  )
})
void test('line break headings and nested emphasis preserve the original source nodes', () => {
  const text = (data) => ({ nodeType: 3, data })
  const tag = (tagName, ...childNodes) => ({ nodeType: 1, tagName, childNodes })
  const article = tag(
    'ARTICLE',
    tag(
      'P',
      tag('STRONG', text('Required Experience'), tag('BR')),
      text('A background in design.'),
      tag('BR'),
      text('Built APIs.'),
      tag('BR'),
      text('Preferred Qualifications'),
      tag('BR'),
    ),
    tag(
      'UL',
      tag('LI', text('Knowledge of '), tag('STRONG', text('product analytics')), text('.')),
    ),
  )
  const rows = extract(collect(article))
  assert.deepEqual(
    rows.map((r) => r.group),
    ['core', 'core', 'preferred'],
  )
  assert.equal(rows.at(-1).text, 'Knowledge of product analytics.')
  assert.equal(rows.at(-1).nodes.length, 3)
  assert.deepEqual(extract([heading('The role'), bullet('Do great work')]), [])
})
void test('one sentence can support two requirements, and offsets survive Unicode', () => {
  const letter = 'Dear team,\n\n🌱 Background. ' + evidence + ' I grew revenue.'
  for (const r of analyze([bullet(managed), bullet(squads)], letter)) {
    assert.equal(r.status, 'covered')
    assert.equal(r.refs.length, 1)
    const ref = r.refs[0]
    assert.equal(letter.slice(ref.start, ref.end), evidence)
  }
  assert.equal(match(managed, letter.replace(evidence, '')).status, 'missing')
})
void test('no full credit for a smaller team, an aspiration, a denial or copied requirements', () => {
  for (const text of [
    'I directly managed one product manager.',
    'I managed five product managers.',
    'I would love to have directly managed two product managers.',
    'I never directly managed two product managers.',
    'I have not directly managed two product managers.',
    managed,
    '',
  ]) {
    assert.notEqual(match(managed, text).status, 'covered', text)
  }
  assert.equal(match(managed, 'I directly managed 3 PMs.').status, 'covered')
})
void test('AI product work is distinct from using AI for product work', () => {
  const req = 'Are genuinely AI-forward and actively use AI in your work.'
  const sentence = 'I wrote requirements and worked on AI agents with engineers.'
  assert.equal(match(req, sentence).status, 'partial')
  assert.equal(match(req, sentence + ' I used AI to prototype a new workflow.').status, 'covered')
})
void test('experience and credentials cannot be inferred from unrelated numbers', () => {
  const req = '8+ years of product management experience'
  assert.equal(match(req, 'I have 9 years of product management experience.').status, 'covered')
  assert.notEqual(
    match(req, 'I have 9 years in sales and led product for two years.').status,
    'covered',
  )
  assert.notEqual(match(req, 'I launched 12 products in eight months.').status, 'covered')
  assert.equal(
    match('Bachelor’s degree in engineering', 'I led two engineering teams.').status,
    'missing',
  )
})
void test('alternative headings and optional bullet', () => {
  const result = extract([
    heading('What We Need To See'),
    bullet('Write code.'),
    bullet('French would be a distinct advantage.'),
    heading('Ways To Stand Out From The Crowd'),
    bullet('Build tools.'),
  ])
  assert.deepEqual(
    result.map((r) => r.group),
    ['core', 'preferred', 'preferred'],
  )
  assert.equal(
    match(
      'Working proficiency in one or more European languages beyond English',
      'I speak fluent French and native English, and I would enjoy the position.',
    ).status,
    'covered',
  )
})
