import test from 'node:test'
import assert from 'node:assert/strict'
import { createEditHistory, historyShortcut } from '../src/lib/edit-history'

void test('undo and redo operate on the edited field and protect external changes', () => {
  const history = createEditHistory()
  history.record('title', 'Head', 'Director')
  history.record('summary', 'PM', 'AI PM')
  assert.equal(
    history.revert(false, () => 'edited elsewhere'),
    undefined,
  )
  assert.deepEqual(
    history.revert(false, () => 'AI PM'),
    { key: 'summary', value: 'PM' },
  )
  assert.deepEqual(
    history.revert(false, () => 'Director'),
    { key: 'title', value: 'Head' },
  )
  assert.deepEqual(
    history.revert(true, () => 'Head'),
    { key: 'title', value: 'Director' },
  )
  assert.deepEqual(
    history.revert(true, () => 'PM'),
    { key: 'summary', value: 'AI PM' },
  )
})

void test('letter history supports clearing text, branching and resetting on regeneration', () => {
  const history = createEditHistory()
  history.record('letter', 'One\nTwo', '')
  assert.equal(history.revert(false, () => '')?.value, 'One\nTwo')
  history.record('letter', 'One\nTwo', 'Changed')
  assert.equal(
    history.revert(true, () => 'One\nTwo'),
    undefined,
  )
  history.clear()
  assert.equal(
    history.revert(false, () => 'Changed'),
    undefined,
  )
})

void test('editor shortcuts support Mac and Control keyboards and skip composition', () => {
  const actions: boolean[] = []
  let prevented = 0
  for (const event of [
    { metaKey: true },
    { metaKey: true, shiftKey: true },
    { ctrlKey: true },
    { ctrlKey: true, key: 'y' },
    { ctrlKey: true, isComposing: true },
    { key: 'z' },
  ]) {
    historyShortcut(
      {
        key: 'z',
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        shiftKey: false,
        isComposing: false,
        preventDefault: () => {
          prevented++
        },
        ...event,
      },
      (forward) => actions.push(forward),
    )
  }
  assert.deepEqual(actions, [false, true, false, true])
  assert.equal(prevented, 4)
})
