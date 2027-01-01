import { createPlatePlugin } from 'platejs/react'
import { SuggestionPlugin } from '@platejs/suggestion/react'
import { getInlineSuggestionData, getSuggestionKey } from '@platejs/suggestion'
import { nanoid } from 'platejs'
import { goesOn, isInserted, nextBulletKey, sameBullet, type Place } from '../lib/resume-bullets'
import { breakOf } from './model'

const blocks = 'li,p,div,h1,h2,h3,h4,h5,h6,section,article,header,footer,main,body'

/** The template's own styles that set the children of an element side by side. */
function columns(template: Document) {
  const sheet = new CSSStyleSheet()
  sheet.replaceSync(
    Array.from(template.querySelectorAll('style'), (style) => style.textContent).join('\n'),
  )
  return Array.from(sheet.cssRules).flatMap((rule) =>
    rule instanceof CSSStyleRule &&
    rule.style.display.includes('flex') &&
    !rule.style.flexDirection.startsWith('column')
      ? [rule.selectorText]
      : [],
  )
}

/** The lines as the template has them. What the person added or split is not in it. */
export function templateLines(template: Document) {
  const places = new Map<string, Place>()
  const rows = columns(template)
  const items = new Map<Element, number>()
  let before: { el: HTMLElement; group: Element | null; place: Place } | undefined
  for (const el of template.querySelectorAll<HTMLElement>('[data-field]')) {
    // The header and the lines of a job flow on as one line, whatever columns the page has.
    const flow = el.closest<HTMLElement>('li,h1,.headline,header,p,article')
    const flows = !!flow?.matches('header,article')
    const group = flow ?? el.closest(blocks)
    if (before && isInserted(el.dataset.field)) {
      // The server moved the rest of the line to a bullet of its own. Here it is still one.
      if (group && before.place.bullet !== undefined) items.set(group, before.place.bullet)
      before = { el, group, place: before.place }
      continue
    }
    const place: Place = { first: true, last: true, gap: '', wide: false }
    const item = el.closest('li')
    if (item && !item.querySelector('li')) {
      place.bullet = items.get(item) ?? places.size
      items.set(item, place.bullet)
    }
    if (before && before.group === group) {
      const between = template.createRange()
      between.setStartAfter(before.el)
      between.setEndBefore(el)
      const around = between.commonAncestorContainer
      const row = around instanceof Element && rows.some((rule) => around.matches(rule))
      const apart =
        !row &&
        (!!between.cloneContents().querySelector('br') ||
          before.el.closest(blocks) !== el.closest(blocks))
      if (flows || !apart) {
        before.place.last = false
        place.first = false
        place.wide = row || apart
        place.gap = (between.toString() || (flow?.dataset.gap ?? '')).replace(/\s+/g, ' ')
        if (place.wide && !place.gap.trim()) place.gap = ' '
      }
    }
    places.set(el.dataset.field!, place)
    before = { el, group, place }
  }
  return places
}

export const placesIn = (html: string) =>
  templateLines(new DOMParser().parseFromString(html, 'text/html'))

// Keep the template's stable field IDs. Pending changes are resolved only
// by the review controls and crossing into another line is never destructive. The fields of one line
// edit as one text, but each keeps its own.
export function fixedFields(bullets: Set<string>, places = new Map<string, Place>()) {
  return createPlatePlugin({
    key: 'resumeFields',
    handlers: {
      // Three clicks select one line. A browser would take every joined line around it.
      onClick({ editor, event }) {
        if (event.detail !== 3 || !(event.target instanceof Element)) return
        const field = event.target.closest<HTMLElement>('[data-field]')?.dataset.field
        let first = editor.children.findIndex((block) => block.field === field)
        if (!field || first < 0) return
        let last = first
        while (first > 0 && goesOn(places, editor.children[first].field)) first--
        while (goesOn(places, editor.children[last + 1]?.field)) last++
        editor.tf.select({ anchor: editor.api.start([first])!, focus: editor.api.end([last])! })
        return true
      },
      // A browser puts text typed at the start of a field into the field before it on the line.
      onDOMBeforeInput({ editor, event }) {
        // Plate wraps the browser's event, whatever its type says.
        const { inputType, data } = (event as unknown as { nativeEvent: InputEvent }).nativeEvent
        const at = editor.selection?.anchor
        if (inputType !== 'insertText' || !data || !at) return
        if (!editor.api.isCollapsed() || !editor.api.isStart(at, [at.path[0]])) return
        const place = places.get(String(editor.children[at.path[0]].field))
        if (!place || place.first) return
        event.preventDefault()
        editor.tf.insertText(data)
        return true
      },
    },
  }).overrideEditor(
    ({
      editor,
      tf: {
        insertText,
        deleteFragment,
        deleteBackward,
        deleteForward,
        insertBreak,
        setNodes,
        unsetNodes,
        mergeNodes,
      },
    }) => {
      function selected() {
        const s = editor.selection
        if (!s || s.anchor.path[0] !== s.focus.path[0]) return
        const index = s.anchor.path[0]
        const block = editor.children[index]
        if (!block || typeof block.field !== 'string') return
        return { index, field: block.field, selection: s }
      }
      const fieldAt = (index: number) => editor.children[index]?.field
      const joined = (from: number, to: number) =>
        from >= 0 &&
        editor.children.slice(from + 1, to + 1).every(({ field }) => goesOn(places, field)) &&
        to < editor.children.length
      /** Deletes a selection across the fields of one line, in each field by itself. */
      function deleteJoined() {
        const edges = editor.selection && editor.api.edges(editor.selection)
        if (!edges) return
        const [start, end] = edges
        const [from, to] = [start.path[0], end.path[0]]
        if (from === to || !joined(from, to)) return
        editor.tf.withNewBatch(() => {
          for (let index = to; index >= from; index--) {
            editor.tf.select({
              anchor: index === from ? start : editor.api.start([index])!,
              focus: index === to ? end : editor.api.end([index])!,
            })
            if (editor.api.isExpanded()) deleteFragment()
          }
          editor.tf.collapse({ edge: 'start' })
        })
      }
      const direct = (change: () => void) =>
        editor.getApi(SuggestionPlugin).suggestion.withoutSuggestions(change)
      const mark = (id = nanoid(), createdAt = Date.now()) => {
        const userId = editor.getOption(SuggestionPlugin, 'currentUserId')!
        return { id, createdAt, type: 'insert' as const, userId }
      }
      const isSuggesting = () => editor.getOption(SuggestionPlugin, 'isSuggesting')
      /** The field behind this one, unless that starts a bullet. */
      const nextOf = (index: number) =>
        isInserted(fieldAt(index + 1)) ? undefined : fieldAt(index + 1)
      /** The suggestion that adds the bullet, while it is open. */
      const addedBy = (index: number) => breakOf(editor.children[index - 1])
      function setBreak(index: number, suggestion: ReturnType<typeof breakOf>) {
        if (suggestion) setNodes({ suggestion }, { at: [index] })
        else unsetNodes('suggestion', { at: [index] })
      }
      return {
        transforms: {
          insertText(text, options) {
            deleteJoined()
            const row = selected()
            if (!row) return
            const added = addedBy(row.index)
            const { anchor } = row.selection
            // Plate would give text before a suggested bullet to that bullet's suggestion.
            const apart =
              isSuggesting() &&
              breakOf(editor.children[row.index]) &&
              editor.api.isCollapsed() &&
              editor.api.isEnd(anchor, [row.index]) &&
              getInlineSuggestionData(editor.children[row.index].children[anchor.path[1]])?.type !==
                'insert'
            if (added || apart) {
              if (editor.api.isExpanded()) editor.tf.deleteFragment()
              const data = mark(added?.id, added?.createdAt)
              const leaf = { text, suggestion: true, [getSuggestionKey(data.id)]: data }
              return direct(() =>
                editor.tf.insertNodes(leaf, { at: editor.selection!, select: true }),
              )
            }
            if (
              !isSuggesting() &&
              editor.api.isCollapsed() &&
              getInlineSuggestionData(
                editor.children[row.index].children[row.selection.anchor.path[1]],
              )
            ) {
              return editor.tf.insertNodes({ text }, { at: row.selection, select: true })
            }
            insertText(text, options)
          },
          deleteFragment(options) {
            if (selected()) deleteFragment(options)
            else deleteJoined()
          },
          deleteBackward(unit) {
            const row = selected()
            if (!row) return
            if (!editor.api.isStart(row.selection.anchor, [row.index])) return deleteBackward(unit)
            if (isInserted(row.field)) {
              const text = editor.api.string([row.index])
              const holds = text || sameBullet(places, row.field, nextOf(row.index))
              // Only a bullet that is still a suggestion can be taken back in this mode.
              if (holds && isSuggesting() && !addedBy(row.index)) return
              // One bullet again: the field before, and a suggested break after this one.
              const kept = breakOf(editor.children[row.index])
              const field = fieldAt(row.index - 1)
              direct(() =>
                editor.tf.withNewBatch(() => {
                  mergeNodes({ at: [row.index] })
                  setNodes({ field }, { at: [row.index - 1] })
                  setBreak(row.index - 1, kept)
                }),
              )
            } else if (joined(row.index - 1, row.index)) {
              editor.tf.select(editor.api.end([row.index - 1])!)
              editor.tf.deleteBackward(unit)
            }
          },
          deleteForward(unit) {
            const row = selected()
            if (!row) return
            if (!editor.api.isEnd(row.selection.anchor, [row.index])) return deleteForward(unit)
            if (joined(row.index, row.index + 1)) {
              editor.tf.select(editor.api.start([row.index + 1])!)
              editor.tf.deleteForward(unit)
            }
          },
          insertBreak() {
            deleteJoined()
            let row = selected()
            if (!row) return
            if (!bullets.has(row.field.split('b')[0])) return insertText('\n')
            // Before a later field of the bullet, that field stays whole and starts the new one.
            if (
              editor.api.isCollapsed() &&
              editor.api.isStart(row.selection.anchor, [row.index]) &&
              !isInserted(row.field) &&
              sameBullet(places, fieldAt(row.index - 1), row.field)
            ) {
              editor.tf.select(editor.api.end([row.index - 1])!)
              row = selected()!
            }
            const { index } = row
            // An open prompt of the assistant is not shown in the line, so it stays there.
            const end = editor.api.end([row.index])!
            const rest = editor.api.string({ anchor: row.selection.focus, focus: end })
            if (editor.api.isCollapsed() && /^ \[\[[^\]]*\]\]$/.test(rest)) editor.tf.select(end)
            const suggested = isSuggesting() || addedBy(index)
            const next = nextBulletKey(row.field, fieldAt(index + 1) as string | undefined)
            editor.tf.withNewBatch(() => {
              if (editor.api.isExpanded()) editor.tf.deleteFragment()
              direct(() => {
                insertBreak()
                setNodes({ field: next }, { at: [index + 1] })
                setBreak(index, suggested ? { ...mark(), isLineBreak: true } : undefined)
                if (editor.api.string([index + 1])) return
                // Without the marks of the text before it.
                editor.tf.replaceNodes({ text: '' }, { at: [index + 1], children: true })
                const start = sameBullet(places, next, nextOf(index + 1)) ? index + 2 : index + 1
                editor.tf.select(editor.api.start([start])!)
              })
            })
          },
          insertData(data) {
            deleteJoined()
            if (selected()) editor.tf.insertText(data.getData('text/plain'))
          },
        },
      }
    },
  )
}
