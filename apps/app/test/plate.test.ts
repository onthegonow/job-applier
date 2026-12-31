import test from 'node:test'
import assert from 'node:assert/strict'
import { createPlateEditor } from 'platejs/react'
import { SuggestionPlugin } from '@platejs/suggestion/react'
import {
  insertSentence,
  makeDocument,
  project,
  resolveSuggestions,
  suggestLine,
  withoutMarks,
} from '../src/plate/model'
import type { TText } from 'platejs'
import { letterSuggestions, resumeSuggestions } from '../src/plate/suggestion'
import { fixedFields } from '../src/plate/fields'

const fields = { t1: 'Name', t2: 'First bullet', t3: 'Another bullet' }
const changes = [
  {
    field: 't3',
    text: 'Improved bullet',
    reason: 'Specify outcome',
    requirementIds: ['one'],
    placeholder: 'Add KPI',
  },
]
function setup() {
  return createPlateEditor({
    plugins: [SuggestionPlugin, fixedFields(new Set(['t2', 't3']))],
    value: makeDocument(fields, changes),
  })
}
void test('reject, accept, undo, redo and manual edits preserve the export boundary', () => {
  const editor = setup()
  const saved = () => project(editor.children)
  assert.deepEqual(saved().fields, fields)
  assert.equal(saved().blocked, false)
  resolveSuggestions(editor, ['t3'], false)
  assert.deepEqual(saved().fields, fields)
  assert.equal(saved().pending.size, 0)
  editor.tf.undo()
  assert.equal(saved().pending.size, 1)
  resolveSuggestions(editor, ['t3'], true)
  assert.equal(saved().fields.t3, 'Improved bullet [[Add KPI]]')
  assert.equal(saved().blocked, true)
  editor.tf.undo()
  assert.equal(saved().blocked, false)
  editor.tf.redo()
  assert.equal(saved().blocked, true)
  editor.tf.select({ path: [0, 0], offset: 0 })
  editor.tf.insertText('[[manual]]')
  assert.equal(saved().fields.t1, '[[manual]]Name')
})
void test('a suggestion for a line that was rewritten since is left out, with its marks', () => {
  const proposed = [
    { field: 't2', original: 'First bullet', text: 'Better first bullet' },
    { field: 't3', original: 'Another bullet', text: 'Better other bullet' },
    { field: 't9', original: 'Removed bullet', text: 'Better removed bullet' },
  ]
  const shown = (now: Record<string, string>, resolved?: Record<string, string>) => {
    const { suggestions, outdated } = resumeSuggestions(proposed, now, 'run', resolved)
    return [suggestions.map(({ field }) => field), outdated]
  }
  assert.deepEqual(shown(fields), [['t2', 't3'], 1])
  const rewritten = { ...fields, t3: 'My own bullet' }
  assert.deepEqual(shown(rewritten), [['t2'], 2])
  // One that was decided, or whose text is there already, is not left out but done.
  assert.deepEqual(shown(rewritten, { t3: 'run', t9: 'run' }), [['t2'], 0])
  assert.deepEqual(shown({ ...fields, t2: 'Better first bullet' }), [['t3'], 1])

  const { suggestions } = resumeSuggestions(proposed, fields, 'run')
  const saved = withoutMarks(makeDocument(fields, suggestions), new Set(['t2']))
  assert.deepEqual([project(saved).fields, [...project(saved).pending]], [fields, ['t2']])
  assert.doesNotMatch(JSON.stringify(saved[2]), /suggestion|Better/)
})
void test('field boundaries, pending text and split identifiers survive keyboard editing', () => {
  const editor = setup()
  const saved = () => project(editor.children).fields
  const cursor = (index: number, offset: number) => editor.tf.select({ path: [index, 0], offset })
  cursor(1, 0)
  editor.tf.deleteBackward('character')
  cursor(1, 12)
  editor.tf.deleteForward('character')
  assert.deepEqual(saved(), fields)
  editor.tf.insertBreak()
  assert.deepEqual(saved(), { ...fields, t2b5: '' })
  editor.tf.deleteBackward('character')
  assert.deepEqual(saved(), fields)
  cursor(1, 5)
  editor.tf.insertBreak()
  assert.deepEqual(saved(), { ...fields, t2: 'First', t2b5: ' bullet' })
  editor.tf.undo()
  assert.deepEqual(saved(), fields)
  editor.tf.redo()
  assert.equal(saved().t2b5, ' bullet')
  editor.tf.select({ anchor: { path: [0, 0], offset: 1 }, focus: { path: [1, 0], offset: 1 } })
  editor.tf.deleteFragment()
  assert.equal(saved().t1, fields.t1)
})

void test('Plate suggestion mode keeps typing separate from reviewer edits on the same field', () => {
  const editor = setup()
  editor.setOption(SuggestionPlugin, 'currentUserId', 'local')
  editor.setOption(SuggestionPlugin, 'isSuggesting', true)
  const saved = () => project(editor.children)
  editor.tf.select({ path: [2, 0], offset: 0 })
  editor.tf.insertText('Proposed ')
  assert.deepEqual(saved().fields, fields)
  assert.equal(saved().pending.size, 2)
  const ids = Array.from(saved().authored.keys())
  assert.equal(ids.length, 1)
  editor
    .getApi(SuggestionPlugin)
    .suggestion.withoutSuggestions(() => resolveSuggestions(editor, ids, true))
  assert.equal(saved().fields.t3, 'Proposed Another bullet')
  editor.tf.undo()
  assert.equal(saved().pending.size, 2)
  editor.tf.redo()
  editor.setOption(SuggestionPlugin, 'isSuggesting', false)
  editor.tf.select({ path: [2, 0], offset: 0 })
  editor.tf.insertText('Direct ')
  assert.equal(saved().fields.t3, 'Direct Proposed Another bullet')
  resolveSuggestions(editor, ['t3'], false)
  assert.equal(saved().fields.t3, 'Direct Proposed Another bullet')
  assert.equal(saved().pending.size, 0)
})

void test('the fields of one printed line edit as one text and each keeps its own', () => {
  const place = { gap: '', wide: false }
  const places = new Map([
    ['t1', { ...place, line: 0, first: true, last: false }],
    ['t2', { ...place, line: 0, first: false, last: true }],
    ['t3', { ...place, line: 2, first: true, last: true }],
  ])
  const line = { t1: 'Example Co', t2: ': did it', t3: 'Next' }
  const editor = createPlateEditor({
    plugins: [SuggestionPlugin, fixedFields(new Set(['t3']), places)],
    value: makeDocument(line, []),
  })
  const saved = () => project(editor.children).fields
  const point = (index: number, offset: number) => ({ path: [index, 0], offset })
  editor.tf.select(point(1, 0))
  editor.tf.deleteBackward('character')
  assert.deepEqual(saved(), { ...line, t1: 'Example C' })
  editor.tf.deleteForward('character')
  assert.deepEqual(saved(), { ...line, t1: 'Example C', t2: ' did it' })
  editor.tf.undo()
  editor.tf.undo()
  assert.deepEqual(saved(), line)
  editor.tf.select(point(2, 0))
  editor.tf.deleteBackward('character')
  editor.tf.select({ anchor: point(1, 2), focus: point(2, 2) })
  editor.tf.insertText('X')
  assert.deepEqual(saved(), line)
  editor.tf.select({ anchor: point(1, 2), focus: point(0, 7) })
  editor.tf.insertText('X')
  assert.deepEqual(saved(), { ...line, t1: 'ExampleX', t2: 'did it' })
  editor.tf.undo()
  editor.setOption(SuggestionPlugin, 'currentUserId', 'local')
  editor.setOption(SuggestionPlugin, 'isSuggesting', true)
  const before = saved()
  editor.tf.select({ anchor: point(0, 2), focus: point(1, 1) })
  editor.tf.deleteFragment()
  assert.deepEqual(saved(), before)
  assert.ok(project(editor.children).pending.size)
})

void test('an approved line goes in as a suggestion of its own, and leaves the others alone', () => {
  const editor = setup()
  const saved = () => project(editor.children)
  const line = { text: 'First better bullet', from: 'Baker, Zorblatt', requirementIds: ['one'] }
  const use = () => {
    const next = suggestLine(editor.children[1].children as TText[], line, 'mine')
    editor
      .getApi(SuggestionPlugin)
      .suggestion.withoutSuggestions(() =>
        editor.tf.withNewBatch(() => editor.tf.replaceNodes(next, { at: [1], children: true })),
      )
  }
  use()
  assert.deepEqual(saved().fields, fields, 'nothing is saved before they accept it')
  assert.deepEqual([...saved().pending].sort(), ['mine', 't3'])
  assert.deepEqual(saved().authored.get('mine')?.reused, line)
  resolveSuggestions(editor, ['mine'], false)
  assert.deepEqual([saved().fields, [...saved().pending]], [fields, ['t3']])
  use()
  resolveSuggestions(editor, ['mine'], true)
  assert.deepEqual([saved().fields.t2, [...saved().pending]], [line.text, ['t3']])
  editor.tf.undo()
  editor.tf.undo()
  assert.deepEqual([saved().fields, [...saved().pending]], [fields, ['t3']])
})

void test('an approved sentence goes in at the cursor of a letter, or at its end', () => {
  const letter = { letter: 'Dear team, I bake.' }
  const editor = createPlateEditor({
    plugins: [SuggestionPlugin, fixedFields(new Set(['letter']))],
    value: makeDocument(letter, []),
  })
  const text = () => project(editor.children).fields.letter
  insertSentence(editor, 'I sell.')
  assert.equal(text(), 'Dear team, I bake. I sell.')
  editor.tf.undo()
  assert.equal(text(), letter.letter)
  editor.tf.select({ path: [0, 0], offset: 'Dear team,'.length })
  insertSentence(editor, 'I sell.')
  assert.equal(text(), 'Dear team, I sell. I bake.')
})

void test('a new letter is suggested paragraph by paragraph on the text that is there', () => {
  const own = 'Dear team,\n\nI bake bread for hospitals.\n\nI like rain.\n\nKind regards'
  const text =
    'Dear team,\n\nI bake bread for two hospitals.\n\nOur ovens never stop.\n\nA walnut tree grows.\n\nKind regards'
  const adapted = [{ text: 'Our ovens never stop.', earlier: 'Ovens never stop.', from: 'Baker' }]
  const changes = letterSuggestions(own, { text, adapted })
  assert.deepEqual(
    changes.map(({ id, original, text, adaptedFrom }) => [id, original, text, adaptedFrom?.text]),
    [
      ['letter:1', 'I bake bread for hospitals.', 'I bake bread for two hospitals.', undefined],
      ['letter:2', 'I like rain.', 'Our ovens never stop.', 'Ovens never stop.'],
      ['letter:3', '', '\n\nA walnut tree grows.', undefined],
    ],
  )
  const open = () => {
    const editor = createPlateEditor({
      plugins: [SuggestionPlugin, fixedFields(new Set(['letter']))],
      value: makeDocument({ letter: own }, changes),
    })
    return { editor, saved: () => project(editor.children) }
  }
  const ids = changes.map(({ id }) => id!)
  // Nothing they wrote is touched before they decide.
  assert.deepEqual([open().saved().fields.letter, [...open().saved().pending]], [own, ids])
  for (const [accept, end] of [
    [true, text],
    [false, own],
  ] as const) {
    const { editor, saved } = open()
    resolveSuggestions(editor, ids, accept)
    assert.deepEqual([saved().fields.letter, saved().pending.size], [end, 0])
  }
  const { editor, saved } = open()
  resolveSuggestions(editor, ['letter:2'], true)
  assert.equal(saved().fields.letter, own.replace('I like rain.', 'Our ovens never stop.'))
  assert.deepEqual([...saved().pending], ['letter:1', 'letter:3'])
  assert.deepEqual(letterSuggestions(text, { text }), [])
  const [last, ...none] = letterSuggestions(own, { text: own.replace('\n\nKind regards', '') })
  assert.deepEqual([last.original, last.text, none], ['\n\nKind regards', '', []])
  // The first and the last paragraph can go, or come, as well.
  for (const [before, after] of [
    [own, 'I like rain.'],
    ['I like rain.', own],
    [own, 'Something else\n'],
  ]) {
    const all = letterSuggestions(before, { text: after })
    const editor = createPlateEditor({
      plugins: [SuggestionPlugin],
      value: makeDocument({ letter: before }, all),
    })
    resolveSuggestions(
      editor,
      all.map(({ id }) => id!),
      true,
    )
    assert.equal(project(editor.children).fields.letter, after)
  }
})
