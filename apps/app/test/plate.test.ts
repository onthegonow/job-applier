import test from 'node:test'
import assert from 'node:assert/strict'
import { createPlateEditor } from 'platejs/react'
import { SuggestionPlugin } from '@platejs/suggestion/react'
import {
  carryOwn,
  insertSentence,
  linesOf,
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

void test('Enter suggests a new bullet, accepted, rejected or taken back as a whole', () => {
  const open = (at: number, index = 1) => {
    const editor = setup()
    editor.setOption(SuggestionPlugin, 'currentUserId', 'local')
    editor.setOption(SuggestionPlugin, 'isSuggesting', true)
    editor.tf.select({ path: [index, 0], offset: at })
    editor.tf.insertBreak()
    return { editor, saved: () => project(editor.children) }
  }
  const type = (editor: ReturnType<typeof setup>, text: string) =>
    text.split('').forEach((letter) => editor.tf.insertText(letter))
  const decide = (editor: ReturnType<typeof setup>, accept: boolean, which = 0) =>
    editor
      .getApi(SuggestionPlugin)
      .suggestion.withoutSuggestions(() =>
        resolveSuggestions(editor, [[...project(editor.children).authored.keys()][which]], accept),
      )
  const names = (editor: ReturnType<typeof setup>) => editor.children.map(({ field }) => field)
  const end = fields.t2.length

  const lines = open(end)
  lines.editor.tf.insertSoftBreak()
  assert.equal([...lines.saved().authored.values()][0].added, '\n')
  const undone = open(end)
  assert.deepEqual(names(undone.editor), ['t1', 't2', 't2b5', 't3'])
  assert.equal(undone.saved().authored.size, 1, 'an empty one can be decided too')
  undone.editor.tf.undo()
  assert.deepEqual(undone.editor.children, setup().children)
  for (const mode of [true, false]) {
    const { editor } = open(end)
    editor.setOption(SuggestionPlugin, 'isSuggesting', mode)
    editor.tf.deleteBackward('character')
    assert.deepEqual(editor.children, setup().children)
  }

  for (const mode of [true, false])
    for (const accept of [true, false]) {
      const { editor, saved } = open(end)
      editor.setOption(SuggestionPlugin, 'isSuggesting', mode)
      type(editor, 'Mine')
      assert.deepEqual(saved().fields, { ...fields, t2b5: '' })
      assert.deepEqual(
        [...saved().authored.values()].map(({ field, added }) => [field, added]),
        [['t2b5', 'Mine']],
      )
      decide(editor, accept)
      assert.deepEqual(saved().fields, accept ? { ...fields, t2b5: 'Mine' } : fields)
      assert.deepEqual([...saved().pending], ['t3'])
    }

  // Split at its start, in its middle and where the assistant suggests other words.
  for (const at of [0, 5]) {
    const { editor, saved } = open(at)
    type(editor, 'X')
    assert.deepEqual(saved().fields, { ...fields, t2b5: '' })
    decide(editor, false)
    assert.deepEqual(saved().fields, fields)
    editor.tf.undo()
    decide(editor, true)
    const t2 = fields.t2.slice(0, at)
    assert.deepEqual(saved().fields, { ...fields, t2, t2b5: 'X' + fields.t2.slice(at) })
  }
  const marked = open(3, 2)
  assert.deepEqual(marked.saved().fields, { ...fields, t3b5: '' })
  decide(marked.editor, false)
  marked.editor.setOption(SuggestionPlugin, 'isSuggesting', false)
  resolveSuggestions(marked.editor, ['t3'], true)
  assert.equal(marked.saved().fields.t3, 'Improved bullet [[Add KPI]]')

  // Each of several is decided by itself, in any order.
  for (const which of [0, 1]) {
    const { editor, saved } = open(end)
    type(editor, 'One')
    editor.tf.insertBreak()
    type(editor, 'Two')
    assert.deepEqual(names(editor), ['t1', 't2', 't2b5', 't2b75', 't3'])
    decide(editor, false, which)
    decide(editor, true)
    const kept = which ? { t2b5: 'One' } : { t2b75: 'Two' }
    assert.deepEqual(saved().fields, { ...fields, ...kept })
  }
  // The assistant's next suggestions leave it where it is, and so does a change of another line.
  const before = open(end)
  type(before.editor, 'Mine')
  const next = [{ ...changes[0], field: 't2', text: 'Next bullet' }, changes[0]]
  const now = { ...fields, t3: 'Rewritten' }
  const carried = carryOwn(makeDocument(now, next), before.editor.children)
  assert.deepEqual(project(carried).fields, { ...now, t2b5: '' })
  assert.deepEqual(
    [...project(carried).pending].sort(),
    [...before.saved().authored.keys(), 't2', 't3'].sort(),
  )
  const rewritten = makeDocument({ ...fields, t2: 'Rewritten' }, [])
  assert.deepEqual(carryOwn(rewritten, before.editor.children), rewritten)
  // What is typed at the end of the line above stays a change of its own.
  const { editor, saved } = open(end)
  type(editor, 'Mine')
  editor.tf.select(editor.api.end([1])!)
  type(editor, ' more')
  assert.deepEqual([...saved().authored.values()].map(({ added }) => added).sort(), [
    ' more',
    'Mine',
  ])
})

void test('the fields of one printed line edit as one text and each keeps its own', () => {
  const place = { gap: '', wide: false }
  const places = new Map([
    ['t1', { ...place, first: true, last: false }],
    ['t2', { ...place, first: false, last: true }],
    ['t3', { ...place, first: true, last: true }],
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

void test('Enter splits a bullet of several fields, and Backspace joins it again', () => {
  const at = (first: boolean, last: boolean, gap = '', bullet?: number) => {
    return {
      ...{ first, last, gap, wide: false },
      ...(bullet !== undefined && { bullet }),
    }
  }
  const places = new Map([
    ['t1', at(true, false, '', 1)],
    ['t2', at(false, false, ': ', 1)],
    ['t3', at(false, false, '; ', 1)],
    ['t4', at(false, true, ': ', 1)],
    ['t5', at(true, true)],
  ])
  const line = { t1: 'Bread', t2: 'baked it', t3: 'Cakes', t4: 'sold them', t5: 'Heading' }
  const open = (index: number, offset: number, suggesting = false, fields: object = line) => {
    const editor = createPlateEditor({
      plugins: [SuggestionPlugin, fixedFields(new Set(['t1', 't2', 't3', 't4']), places)],
      value: makeDocument(fields as Record<string, string>, [], Object.keys(fields).sort()),
    })
    editor.setOption(SuggestionPlugin, 'currentUserId', 'local')
    editor.setOption(SuggestionPlugin, 'isSuggesting', suggesting)
    editor.tf.select({ path: [index, 0], offset })
    const shown = () => {
      const lines = linesOf(editor.children, places)
      return editor.children
        .map((block) => {
          const { first, last, gap } = lines.get(String(block.field))!
          const text = (block.children as TText[]).map((leaf) => leaf.text).join('')
          return (first ? '' : gap) + text + (last ? '|' : '')
        })
        .join('')
    }
    return { editor, shown, saved: () => project(editor.children, places) }
  }
  const whole = 'Bread: baked it; Cakes: sold them|Heading|'
  const cases: [number, number, object, string][] = [
    // Before the later field, and at the end of the one before it.
    [2, 0, { t2b5: '\n' }, 'Bread: baked it|Cakes: sold them|Heading|'],
    [1, 8, { t2b5: '\n' }, 'Bread: baked it|Cakes: sold them|Heading|'],
    [1, 5, { t2: 'baked', t2b5: ' it' }, 'Bread: baked| it; Cakes: sold them|Heading|'],
    [2, 2, { t3: 'Ca', t3b5: 'kes' }, 'Bread: baked it; Ca|kes: sold them|Heading|'],
    [3, 9, { t4b5: '' }, 'Bread: baked it; Cakes: sold them||Heading|'],
    [0, 0, { t1: '', t1b5: 'Bread' }, '|Bread: baked it; Cakes: sold them|Heading|'],
  ]
  for (const [index, offset, change, lines] of cases) {
    const { editor, saved, shown } = open(index, offset)
    const start = editor.children
    assert.equal(shown(), whole)
    editor.tf.insertBreak()
    assert.deepEqual(saved().fields, { ...line, ...change })
    assert.equal(shown(), lines)
    const split = editor.children
    editor.tf.undo()
    assert.deepEqual(editor.children, start)
    editor.tf.redo()
    assert.deepEqual(editor.children, split)
    // It opens again as it was saved.
    const again = open(0, 0, false, saved().fields)
    assert.deepEqual([again.saved().fields, again.shown()], [saved().fields, lines])
    editor.tf.deleteBackward('character')
    assert.deepEqual([saved().fields, shown()], [line, whole])

    const mine = open(index, offset, true)
    mine.editor.tf.insertBreak()
    assert.deepEqual([mine.saved().authored.size, mine.shown()], [1, lines])
    assert.equal(
      linesOf(mine.editor.children, places, false).get('t3')!.gap,
      '; ',
      'viewing shows the line as it is still saved',
    )
    const decide = (accept: boolean) =>
      mine.editor
        .getApi(SuggestionPlugin)
        .suggestion.withoutSuggestions(() =>
          resolveSuggestions(mine.editor, [...mine.saved().authored.keys()], accept),
        )
    decide(false)
    assert.deepEqual([mine.saved().fields, mine.shown()], [line, whole])
    mine.editor.tf.undo()
    decide(true)
    assert.deepEqual([mine.saved().fields, mine.shown()], [{ ...line, ...change }, lines])
    const back = open(index, offset, true)
    back.editor.tf.insertBreak()
    back.editor.tf.deleteBackward('character')
    assert.deepEqual([back.saved().authored.size, back.shown()], [0, whole])
  }
  const named = open(2, 0, true)
  named.editor.tf.insertBreak()
  assert.equal([...named.saved().authored.values()][0].added, 'Cakes: sold them')
  // The cursor is before the field that moved, so Enter again leaves an empty bullet above it.
  named.editor.tf.insertBreak()
  assert.equal(named.shown(), 'Bread: baked it||Cakes: sold them|Heading|')
  const soft = open(1, 5)
  soft.editor.tf.insertSoftBreak()
  assert.equal(soft.saved().fields.t2, 'baked\n it')
  const heading = open(4, 4)
  heading.editor.tf.insertBreak()
  assert.equal(heading.saved().fields.t5, 'Head\ning')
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
  // Enter in a letter is a line in its one text, also as a suggestion.
  const lines = createPlateEditor({
    plugins: [SuggestionPlugin, fixedFields(new Set())],
    value: makeDocument(letter, []),
  })
  lines.setOption(SuggestionPlugin, 'currentUserId', 'local')
  lines.setOption(SuggestionPlugin, 'isSuggesting', true)
  lines.tf.select(lines.api.end([])!)
  lines.tf.insertBreak()
  assert.deepEqual(
    [...project(lines.children).authored.values()].map(({ added }) => added),
    ['\n'],
  )
  assert.deepEqual([project(lines.children).fields, lines.children.length], [letter, 1])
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
