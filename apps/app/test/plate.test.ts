import test from 'node:test'
import assert from 'node:assert/strict'
import { createPlateEditor } from 'platejs/react'
import { SuggestionPlugin } from '@platejs/suggestion/react'
import { makeDocument, project, resolveSuggestions } from '../src/plate/model'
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
