import test from 'node:test'
import assert from 'node:assert/strict'
import { collect, extract } from '../../../packages/functions/src/job-applier/extract.js'
const heading = (text) => ({ text, list: false })
const bullet = (text) => ({ text, list: true })
const managed = 'Have directly managed at least 2 electricians.'
const rewiring = 'Experience rewiring hospitals.'

void test('qualification lists are distinct from duties, perks and preferred criteria', () => {
  const result = extract([
    heading('Responsibilities'),
    bullet('Wire homes.'),
    heading('What we’re looking for'),
    heading('You may be a strong fit if you:'),
    bullet(managed),
    bullet(rewiring),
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
      [2, 'core', rewiring],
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
})
