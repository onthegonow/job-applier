import test from 'node:test'
import assert from 'node:assert/strict'
import { createTable, getCoreRowModel, type TableState } from '@tanstack/react-table'
import {
  add,
  bySeniority,
  byWeight,
  changes,
  merge,
  pick,
  place,
  rebase,
  remove,
  removeTitle,
  split,
  step,
  tidy,
  tie,
  underOwn,
  wholeTitle,
  type Idea,
  type Target,
} from '../src/lib/priorities'
import { moveColumn, orderedColumns, readLayout, clampWidth } from '../src/lib/table-layout'

const ids = ['a', 'b', 'c', 'd']
function grid(raw: string | null = null) {
  const table = createTable({
    columns: ids.map((id) => ({ id, accessorFn: () => id, minSize: 48, maxSize: 800 })),
    data: [{}],
    renderFallbackValue: null,
    getCoreRowModel: getCoreRowModel(),
    state: {},
    onStateChange: (update) =>
      table.setOptions((opts) => ({
        ...opts,
        state: typeof update === 'function' ? update(opts.state as TableState) : update,
      })),
  })
  table.setOptions((opts) => ({
    ...opts,
    state: { ...table.initialState, ...readLayout(raw, ids) },
  }))
  return table
}
void test('column layouts tolerate corrupt preferences, missing columns and new columns', () => {
  assert.deepEqual(readLayout('bad', ids), readLayout(null, ids))
  const table = grid(
    JSON.stringify({
      columnOrder: ['c', 'old', 'a', 'c'],
      columnSizing: { c: 213, old: 55, a: -10 },
      columnPinning: { left: ['a', 'a'], right: ['a', 'b', 'old'] },
    }),
  )
  assert.deepEqual(
    orderedColumns(table).map((c) => c.id),
    ['a', 'c', 'd', 'b'],
  )
  assert.deepEqual(table.getState().columnSizing, { c: 213 })
  assert.equal(clampWidth(table.getColumn('a')!, 22), 48)
  assert.equal(clampWidth(table.getColumn('a')!, 1000), 800)
})
void test('moving and pinning preserve header and cell alignment through hiding, reload and reset', () => {
  const table = grid()
  table.getColumn('c')!.toggleVisibility(false)
  moveColumn(table, 'a', 'd')
  table.getColumn('d')!.pin('left')
  table.getColumn('b')!.pin('right')
  table.setColumnSizing({ a: 234, b: 321 })
  assert.deepEqual(
    table
      .getRowModel()
      .rows[0].getVisibleCells()
      .map((c) => c.column.id),
    ['d', 'a', 'b'],
  )
  moveColumn(table, 'a', 'd')
  assert.deepEqual(table.getState().columnPinning.left, ['a', 'd'])
  const restored = grid(JSON.stringify(table.getState()))
  assert.deepEqual(
    restored.getHeaderGroups()[0].headers.map((h) => h.id),
    ['a', 'd', 'c', 'b'],
  )
  assert.equal(restored.getColumn('d')!.getStart('left'), 234)
  restored.resetColumnPinning(true)
  restored.resetColumnOrder(true)
  restored.resetColumnSizing(true)
  assert.deepEqual(
    orderedColumns(restored).map((c) => c.id),
    ids,
  )
  assert.deepEqual(restored.getState().columnSizing, {})
})

const nurse: Idea = {
  name: 'Nurse',
  titles: [
    { title: 'Registered Nurse', level: 1, recommended: true },
    { title: 'Head Nurse', level: 2, recommended: true },
  ],
}
const role = (name: string, ...titles: string[]) => ({
  name,
  titles: titles.length ? titles : [name],
})

void test('typed roles are split, merged whatever their capitals, and ticked where they belong', () => {
  assert.deepEqual(split(' School  Nurse, school nurse\nMidwife,, '), ['School Nurse', 'Midwife'])
  // A suggested role takes all its levels, and a typed level is ticked in its role.
  const { list } = add([role('Midwife')], ['NURSE', 'midwife', 'head nurse'], [nurse], 'roles')
  assert.deepEqual(list, [role('Midwife'), role('Nurse', 'Registered Nurse', 'Head Nurse')])
  // A level alone would match any work, so it stays in the field.
  assert.deepEqual(add([], ['Director', 'Chief of Staff'], [], 'roles').left, ['Director'])
  // A suggestion of the work they already look for adds its levels there, and is no other role.
  const own = [{ name: 'Ward work', titles: ['Head Nurse', 'Lead Nurse'], active: true }]
  const [under, ...others] = underOwn([nurse], own)
  assert.deepEqual([under.name, under.from, others], ['Ward work', [nurse.name], []])
  const none = { roles: [], titles: [], industries: [] }
  const deletedWith = (...more: Target[]) => {
    const all = { roles: [...own, ...more], industries: [], deleted: none }
    return remove(all, 'roles', 'Ward work', under).deleted.roles
  }
  assert.deepEqual(deletedWith(), ['Ward work', nurse.name])
  assert.deepEqual(deletedWith(role('Registered Nurse')), ['Ward work'], 'the other needs it')
  // In a role it is short for one of its titles.
  const ladder = ['Senior Director of Nursing', 'Director of Nursing', 'Senior Nurse']
  assert.deepEqual(
    ['director', 'Senior', 'Lead', 'Midwife'].map((typed) => wholeTitle(typed, ladder)),
    ['Director of Nursing', 'Senior Nurse', undefined, 'Midwife'],
  )
  assert.deepEqual(
    bySeniority(['Ward Clerk', 'Registered Nurse', 'head nurse'], [nurse]).map(
      ({ title }) => title,
    ),
    ['Head Nurse', 'Registered Nurse', 'Ward Clerk'],
  )
  const many = Array.from({ length: 12 }, (_, i) => 'Role ' + i)
  assert.deepEqual(add([], many, [], 'industries').left, ['Role 10', 'Role 11'])
  assert.deepEqual(add([], ['x'.repeat(101)], [], 'roles').list, [])
  // A role that takes over the only title of another one also takes its place.
  const picked = pick(
    [role('Registered Nurse'), role('Midwife')],
    role('Nurse', 'Registered nurse'),
  )
  assert.deepEqual(picked, [role('Nurse', 'Registered nurse'), role('Midwife')])
})

void test('unsaved edits stay on top of what was changed elsewhere', () => {
  const base = [role('A', 'a1', 'a2'), role('B'), role('C'), role('D')]
  // Here: C first, B gone, a3 added to A. There: a2 and D gone, E added.
  const mine = [role('C'), role('A', 'a1', 'a2', 'a3'), role('D')]
  const theirs = [role('A', 'a1'), role('B'), role('C'), role('E')]
  const next = rebase(base, mine, theirs)
  assert.deepEqual(next, [role('C'), role('A', 'a1', 'a3'), role('E')])
  assert.deepEqual(rebase(base, base, theirs), theirs)
  assert.deepEqual(rebase(base, mine, base), mine)
  assert.deepEqual(changes(theirs, next), { added: [], removed: ['B'], edited: ['A'], moved: true })
  // One that was changed here stays, even when it is gone there.
  assert.deepEqual(rebase([role('A')], [role('A', 'a1')], []), [role('A', 'a1')])
  // Switched off here and moved there: both stay.
  const on = (each: Target, active = true) => ({ ...each, active })
  assert.deepEqual(
    rebase(
      [on(base[0]), on(base[1])],
      [on(base[0]), on(base[1], false)],
      [on(base[1]), on(base[0])],
    ),
    [on(base[1], false), on(base[0])],
  )
})

void test('what is deleted stays gone until it is typed again, and undo gives back its place', () => {
  const deleted = { roles: [], titles: [], industries: [] }
  const all = tidy({
    roles: [role('Nurse', 'Head Nurse', 'School Nurse'), role('Midwife'), role('Porter')],
    industries: [role('Clinics')],
    deleted,
  })
  assert.deepEqual(
    all.roles.map(({ active }) => !!active),
    [true, false, false],
  )
  const less = removeTitle(all, 'Nurse', 'head nurse')
  assert.deepEqual([less.roles[0].titles, less.deleted.titles], [['School Nurse'], ['head nurse']])
  // The last title takes the role along, and the next role is searched.
  const gone = removeTitle(less, 'Nurse', 'School Nurse')
  assert.deepEqual(gone.roles, [{ ...role('Midwife'), active: true }, role('Porter')])
  assert.deepEqual(gone.deleted.roles, ['Nurse'])
  assert.deepEqual(merge(gone, less, gone), less)
  const typed = add(gone.roles, ['nurse'], [], 'roles').list
  assert.deepEqual(tidy({ ...gone, roles: typed }).deleted.roles, [])
  assert.deepEqual(remove(gone, 'industries', 'Clinics').deleted.industries, ['Clinics'])
})

void test('factors move, tie and part, and given weights become an order', () => {
  const order = [['role'], ['pay', 'place'], ['field']]
  assert.deepEqual(step(order, 'role', 1), [['pay', 'place'], ['role'], ['field']])
  assert.deepEqual(step(order, 'pay', -1), [['role'], ['pay'], ['place'], ['field']])
  assert.deepEqual(step(order, 'role', -1), order)
  assert.deepEqual(place(order, 'field', 0), [['field'], ['role'], ['pay', 'place']])
  assert.deepEqual(place(order, 'role', 1), [['pay', 'place'], ['role'], ['field']])
  assert.deepEqual(tie(order, 'field'), [['role'], ['pay', 'place', 'field']])
  assert.deepEqual(tie(order, 'place'), [['role'], ['pay'], ['place'], ['field']])
  assert.deepEqual(byWeight(['role', 'pay', 'place'], { role: 40, pay: 0, place: 40 }), {
    order: [['role', 'place']],
    doesNotMatter: ['pay'],
  })
})
