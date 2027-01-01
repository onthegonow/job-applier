import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { act, createElement, useEffect } from 'react'
import { createRoot } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createTable, getCoreRowModel, type TableState } from '@tanstack/react-table'
import {
  add,
  bySeniority,
  byWeight,
  changes,
  merge,
  moveWeight,
  pick,
  rankOf,
  rebase,
  remove,
  removeTitle,
  split,
  tidy,
  underOwn,
  wholeTitle,
  type Idea,
  type Target,
} from '../src/lib/priorities'
import { AttributionProvider } from '../src/components/editor/Attribution'
import { CoveragePanel, type Finding } from '../src/components/editor/Requirements'
import { desktop } from '../src/lib/desktop'
import { keepInView } from '../src/lib/pane'
import { byTrack, tabOf } from '../src/lib/tracks'
import {
  moveColumn,
  orderedColumns,
  readLayout,
  readTable,
  clampWidth,
} from '../src/lib/table-layout'
import { savedViews, useViewChoice } from '../src/lib/views'

const ids = ['a', 'b', 'c', 'd']
function grid(saved?: unknown) {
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
    state: { ...table.initialState, ...readLayout(saved, ids) },
  }))
  return table
}
void test('column layouts tolerate corrupt preferences, missing columns and new columns', () => {
  assert.deepEqual(readLayout('bad', ids), readLayout(undefined, ids))
  const table = grid({
    columnOrder: ['c', 'old', 'a', 'c'],
    columnSizing: { c: 213, old: 55, a: -10 },
    columnPinning: { left: ['a', 'a'], right: ['a', 'b', 'old'] },
  })
  assert.deepEqual(
    orderedColumns(table).map((c) => c.id),
    ['a', 'c', 'd', 'b'],
  )
  assert.deepEqual(table.getState().columnSizing, { c: 213 })
  assert.equal(clampWidth(table.getColumn('a')!, 22), 48)
  assert.equal(clampWidth(table.getColumn('a')!, 1000), 800)
  const initial = { columnVisibility: { b: false, d: false }, sorting: [{ id: 'a', desc: true }] }
  for (const saved of [undefined, 'bad', { sorting: 3, columnFilters: [null], filters: 'yes' }]) {
    const { columnVisibility, sorting, columnFilters, filters } = readTable(saved, ids, initial)
    assert.deepEqual({ columnVisibility, sorting }, initial)
    assert.deepEqual([columnFilters, filters], [[], false])
  }
  const view = readTable(
    {
      columnVisibility: { a: false, b: true, old: false, c: 'no' },
      sorting: [
        { id: 'old', desc: true },
        { id: 'c', desc: false },
      ],
      columnFilters: [
        { id: 'c', value: 'x' },
        { id: 'a', value: 4 },
      ],
      filters: true,
    },
    ids,
    initial,
  )
  assert.deepEqual(view.columnVisibility, { a: false, b: true, d: false })
  assert.deepEqual(view.sorting, [{ id: 'c', desc: false }])
  assert.deepEqual([view.columnFilters, view.filters], [[{ id: 'c', value: 'x' }], true])
})
void test('the tabs above the jobs filter by track, and choices that are gone fall back', () => {
  const tracks = [
    { trackId: 'one', name: 'Product lead' },
    { trackId: 'two', name: 'Clinic sales' },
  ]
  const job = (id: string, track: string | null, reason: string | null, chosen = false) => ({
    ...{ id, standing: { track, reason, chosen, also: null, place: null, of: 0 } },
  })
  const jobs = [
    job('placed', 'two', 'Synthetic reason.'),
    job('by hand', 'one', null, true),
    job('in none', null, 'Synthetic reason.'),
    job('none by hand', null, null, true),
    job('not read yet', null, null),
  ]
  assert.deepEqual(
    byTrack(tracks, jobs).map((tab) => [tab.id, tab.jobs.map(({ id }) => id)]),
    [
      ['all', jobs.map(({ id }) => id)],
      ['one', ['by hand']],
      ['two', ['placed']],
      ['other', ['in none', 'none by hand']],
    ],
  )
  assert.equal(tabOf(tracks, 'two'), 'two')
  assert.equal(tabOf(tracks, 'other'), 'other')
  for (const saved of ['all', 'removed']) assert.equal(tabOf(tracks, saved), 'all')
  assert.equal(tabOf([], 'other'), 'all')
})
void test('a view that the person chose holds for every job, also after a new start', async (t) => {
  const sent: unknown[] = []
  t.mock.method(desktop, 'post', async (_route: string, input: unknown) => {
    sent.push(input)
    return { saved: true }
  })
  let pick: (next: 'company' | 'progress') => void = () => {}
  let show = pick
  const Chosen = () => {
    const [value, choose, only] = useViewChoice('tracker:group-by', 'progress', [
      'company',
      'progress',
    ])
    useEffect(() => {
      pick = choose
      show = only
    })
    return value
  }
  const page = (client: QueryClient, job: string) =>
    createElement(QueryClientProvider, { client }, createElement(Chosen, { key: job }))
  const opened = (saved: object) => {
    const client = new QueryClient()
    client.setQueryData(savedViews.queryKey, saved as never)
    return client
  }
  const client = opened({})
  browser(t)
  const host = new Element('DIV')
  const root = createRoot(host as unknown as HTMLElement)
  await act(async () => root.render(page(client, 'one')))
  // What a link shows is no choice, and opening a page saves nothing.
  await act(async () => show('company'))
  assert.deepEqual([host.textContent, sent], ['company', []])
  await act(async () => root.render(page(client, 'two')))
  assert.equal(host.textContent, 'progress')
  await act(async () => pick('company'))
  await act(async () => root.render(page(client, 'three')))
  assert.equal(host.textContent, 'company')
  assert.deepEqual(sent, [{ name: 'tracker:group-by', value: 'company' }])
  await act(async () => root.unmount())
  const started = (saved: object) => renderToStaticMarkup(page(opened(saved), 'four'))
  assert.equal(started({ 'tracker:group-by': 'company' }), 'company')
  assert.equal(started({ 'tracker:group-by': 'track' }), 'progress')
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
  const restored = grid(table.getState())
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

void test('factors go by their numbers, and a moved one takes the number of its new place', () => {
  const weights = { role: 40, pay: 0, place: 150, field: 40 }
  const list = byWeight(['role', 'pay', 'place', 'field'], weights)
  assert.deepEqual(list, ['place', 'role', 'field', 'pay'])
  assert.deepEqual(
    list.map((item) => rankOf(list, weights, item)),
    [1, 2, 2, null],
  )
  assert.deepEqual(moveWeight(list, weights, 0, 2), {
    order: ['role', 'field', 'place', 'pay'],
    weights: { role: 150, field: 40, place: 40, pay: 0 },
  })
})

/** As much of a page as React needs to keep its elements in. It lays nothing out. */
class Element {
  childNodes: Element[] = []
  parentNode: Element | null = null
  attributes: Record<string, string> = {}
  style = { setProperty() {} }
  nodeType = 1
  namespaceURI = 'http://www.w3.org/1999/xhtml'
  ownerDocument: unknown
  constructor(
    public nodeName: string,
    public nodeValue = '',
  ) {
    this.ownerDocument = page
  }
  get tagName() {
    return this.nodeName
  }
  get all(): Element[] {
    return [this, ...this.childNodes.flatMap((node) => node.all)]
  }
  get textContent(): string {
    return this.nodeValue + this.childNodes.map((node) => node.textContent).join('')
  }
  set textContent(text: string) {
    this.childNodes = text ? [new Element('#text', text)] : []
  }
  insertBefore(node: Element, before: Element | null) {
    node.parentNode?.removeChild(node)
    node.parentNode = this
    this.childNodes.splice(before ? this.childNodes.indexOf(before) : Infinity, 0, node)
  }
  appendChild(node: Element) {
    this.insertBefore(node, null)
  }
  removeChild(node: Element) {
    this.childNodes = this.childNodes.filter((each) => each !== node)
    node.parentNode = null
  }
  setAttribute(name: string, value: unknown) {
    this.attributes[name] = String(value)
  }
  removeAttribute(name: string) {
    delete this.attributes[name]
  }
  querySelector() {
    return null
  }
  /** Of a select, which React sets one by one. */
  get options() {
    return this.all.filter((node) => node.nodeName === 'OPTION')
  }
  addEventListener() {}
  removeEventListener() {}
  /** What React would call for this event. */
  handler(name: string): (event: object) => void {
    const key = Object.keys(this).find((each) => each.startsWith('__reactProps$'))!
    return (this as unknown as Record<string, Record<string, () => void>>)[key]![name]!
  }
}
const page = {
  nodeType: 9,
  defaultView: null as unknown,
  activeElement: null,
  createElement: (name: string) => new Element(name.toUpperCase()),
  createElementNS: (_: string, name: string) => new Element(name),
  createTextNode: (text: string) => new Element('#text', text),
  querySelectorAll: () => [],
  addEventListener() {},
  removeEventListener() {},
}

/** As much of a page as React needs to mount a component. */
function browser(t: TestContext) {
  class Frame {}
  const listeners = { addEventListener() {}, removeEventListener() {} }
  const location = { search: '' }
  const window = { document: page, HTMLIFrameElement: Frame, location, clearTimeout, ...listeners }
  page.defaultView = window
  const globals = {
    ...{ document: page, window, HTMLIFrameElement: Frame, IS_REACT_ACT_ENVIRONMENT: true },
    ...{ requestAnimationFrame: () => 0, cancelAnimationFrame() {} },
  }
  for (const [name, value] of Object.entries(globals)) {
    const before = Object.getOwnPropertyDescriptor(globalThis, name)
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true })
    t.after(() => {
      if (before) Object.defineProperty(globalThis, name, before)
      else Reflect.deleteProperty(globalThis, name)
    })
  }
}
void test('choosing a requirement and refreshing the list keep every cell of its rows', async (t) => {
  browser(t)
  const quote = 'Sorted the tool shelf.'
  // A missing requirement has no passage to show.
  const findings = (reason: string) =>
    (['covered', 'partial', 'missing'] as const).map((status, i): Finding => {
      const refs = status === 'missing' ? [] : [{ quote, start: 0, end: quote.length }]
      const text = 'Invented requirement ' + (i + 1)
      return {
        ...{ id: 'r' + (i + 1), number: i + 1, text, quote: text, group: 'core', nodes: [] },
        priority: i ? 'P2' : 'P1',
        ...{ status, reason, refs, citations: [] },
      }
    })
  const container = new Element('DIV')
  const root = createRoot(container as unknown as HTMLElement)
  const client = new QueryClient()
  const show = (reason: string) =>
    act(async () =>
      root.render(
        createElement(
          QueryClientProvider,
          { client },
          createElement(AttributionProvider, {
            ...{ jobId: '42', step: 'letter' },
            children: createElement(CoveragePanel, {
              ...{ kind: 'letter', rows: findings(reason), review: true, toggle() {} },
              ...{ fromSheet: true, extraction: { phase: 'done' } },
            }),
          }),
        ),
      ),
    )
  const named = (name: string) => container.all.filter((node) => node.nodeName === name)
  const rows = () => named('TR').filter((row) => row.attributes['data-row-id'])
  const cells = () => rows().flatMap((row) => row.all.filter((node) => node.nodeName !== '#text'))
  await show('First reading')
  const mounted = cells()
  assert.equal(rows().length, 3)
  // A group without rows keeps its heading, so that one can be dragged into it.
  assert.deepEqual(
    named('TR').flatMap(
      (row) => row.attributes['data-group'] ?? row.attributes['data-row-id'] ?? [],
    ),
    ['P1', 'r1', 'P2', 'r2', 'r3', 'P3'],
  )
  for (const at of [2, 1, 0]) {
    const row = rows()[at]!
    await act(async () => row.handler('onClick')({ target: { closest: () => null } }))
    const chosen = rows().map((each) => each.attributes['aria-selected'])
    assert.deepEqual(
      chosen,
      [0, 1, 2].map((each) => String(each === at)),
    )
    assert.equal(named('SECTION').length, 1)
    assert.equal(
      cells().every((node, i) => node === mounted[i]),
      true,
      'cells were replaced',
    )
  }
  await show('Second reading')
  assert.equal(
    cells().every((node, i) => node === mounted[i]),
    true,
    'cells were replaced',
  )
  await act(async () => root.unmount())
})

void test('a chosen row shows whole above the evidence, without hiding its start', () => {
  const box = (top: number, bottom: number) => ({ getBoundingClientRect: () => ({ top, bottom }) })
  const moved = (top: number, bottom: number, headings = 0) => {
    const querySelector = () => ({ offsetHeight: headings })
    const list = { ...box(100, 500), scrollTop: 1000, querySelector }
    keepInView(list as unknown as globalThis.Element, box(top, bottom) as globalThis.Element)
    return list.scrollTop - 1000
  }
  assert.deepEqual([moved(200, 400), moved(50, 300), moved(300, 540)], [0, 0, 40])
  assert.deepEqual([moved(150, 900), moved(80, 900)], [50, 0])
  // The headings stay over the top of the list.
  assert.deepEqual([moved(150, 900, 40), moved(130, 900, 40)], [10, 0])
})
