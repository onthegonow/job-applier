import test from 'node:test'
import assert from 'node:assert/strict'
import { createTable, getCoreRowModel, type TableState } from '@tanstack/react-table'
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
