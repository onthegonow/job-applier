import {
  acceptSuggestion,
  rejectSuggestion,
  getSuggestionKey,
  getInlineSuggestionData,
} from '@platejs/suggestion'
import type { SlateEditor, TElement, Value, TText } from 'platejs'
import { diffWordsWithSpace } from 'diff'
import { goesOn, isInserted, sameBullet, type Places } from '../lib/resume-bullets'
import type { ReusedLine } from '../lib/line-targets'
import { idOf, type Suggestion } from './suggestion'

type Fields = Record<string, string>
const userId = 'reviewer'

/** The words that change. A paragraph with little in common is easier to read as a whole. */
function wordChanges(before: string, after: string, prose: boolean) {
  const parts = diffWordsWithSpace(before, after)
  const kept = parts
    .flatMap(({ added, removed, value }) => (added || removed ? [] : value))
    .join('')
  if (!prose || !before || !after || kept.length > Math.max(before.length, after.length) * 0.4)
    return parts
  return [
    { value: before, added: false, removed: true },
    { value: after, added: true, removed: false },
  ]
}

/** What is saved of a field that only starts a bullet, for the fields behind it on the line. */
const onlyStarts = '\n'

export function makeDocument(
  fields: Fields,
  changes: Suggestion[],
  order = Object.keys(fields),
): Value {
  return order.map((field) => {
    const saved = fields[field] ?? ''
    const before = isInserted(field) && saved === onlyStarts ? '' : saved
    const children: TText[] = []
    let done = 0
    for (const change of changes.filter((c) => c.field === field)) {
      const id = idOf(change)
      const { at, original = '', text, placeholder } = change
      const mark = (text: string, type: 'insert' | 'remove') => ({
        ...{ text, suggestion: true },
        [getSuggestionKey(id)]: { id, type, userId, createdAt: 1 },
      })
      if (at !== undefined && at > done) children.push({ text: before.slice(done, at) })
      const old = at === undefined ? before : original
      for (const { value, added, removed } of wordChanges(old, text, at !== undefined))
        children.push(
          added || removed ? mark(value, removed ? 'remove' : 'insert') : { text: value },
        )
      if (placeholder)
        children.push(mark(' [[' + placeholder.replace(/[[\]]/g, '').trim() + ']]', 'insert'))
      done = (at ?? 0) + old.length
    }
    if (done < before.length) children.push({ text: before.slice(done) })
    return { type: 'p', field, children: children.length ? children : [{ text: '' }] }
  })
}

/**
 * A line of the résumé with an approved one suggested in its place, as the person's own change. What
 * else is marked in the line, such as a comment, stays on the words that stay.
 */
export function suggestLine(children: TText[], line: ReusedLine, id: string): TText[] {
  const key = getSuggestionKey(id)
  const mark = { id, userId: 'local', createdAt: Date.now(), reused: line }
  const left = children.map((leaf) => ({ ...leaf }))
  const take = (length: number) => {
    const taken: TText[] = []
    while (length > 0 && left.length) {
      const [leaf] = left
      const text = leaf.text.slice(0, length)
      if (text) taken.push({ ...leaf, text })
      length -= text.length
      leaf.text = leaf.text.slice(text.length)
      if (!leaf.text) left.shift()
    }
    return taken
  }
  const before = children.map(({ text }) => text).join('')
  return diffWordsWithSpace(before, line.text).flatMap((part): TText[] => {
    if (part.added)
      return [{ text: part.value, suggestion: true, [key]: { ...mark, type: 'insert' } }]
    const taken = take(part.value.length)
    return part.removed
      ? taken.map((leaf) => ({ ...leaf, suggestion: true, [key]: { ...mark, type: 'remove' } }))
      : taken
  })
}

/** Puts a sentence at the cursor of a letter, or at its end, with a space around it. */
export function insertSentence(editor: SlateEditor, text: string) {
  const at = editor.selection ? editor.api.edges(editor.selection)?.[1] : editor.api.end([])
  if (!at) return
  const block = [at.path[0]]
  const before = editor.api.string({ anchor: editor.api.start(block)!, focus: at })
  const after = editor.api.string({ anchor: at, focus: editor.api.end(block)! })
  editor.tf.withNewBatch(() => {
    editor.tf.select(at)
    editor.tf.insertText((/\S$/u.test(before) ? ' ' : '') + text + (/^\S/u.test(after) ? ' ' : ''))
  })
}

type Break = { id: string; createdAt: number }
/** Plate's mark of a suggested line break. It is on the bullet before the one it adds. */
export function breakOf(block?: TElement) {
  const mark = block?.suggestion as (Break & { type: string; isLineBreak?: boolean }) | undefined
  return mark?.isLineBreak && mark.type === 'insert' ? mark : undefined
}

type Authored = {
  field: string
  added: string
  removed: string
  reused?: ReusedLine
  /** Whether it is a bullet of its own. */
  bullet?: boolean
}
const shownText = (block: TElement) =>
  (block.children as TText[])
    .filter((leaf) => getInlineSuggestionData(leaf)?.type !== 'remove')
    .map((leaf) => leaf.text)
    .join('')
export type Line = { first: boolean; last: boolean; gap: string }
/**
 * How the fields stand on their lines, with the bullets that the person split. Without the open
 * suggestions, the line is still the one it was.
 */
export function linesOf(value: Value, places: Places, open = true) {
  const starts = (index: number) =>
    !(
      goesOn(places, value[index].field) ||
      (!open && isInserted(value[index].field) && breakOf(value[index - 1]))
    )
  return new Map(
    value.map((block, index): [string, Line] => {
      let before = index - 1
      if (!open)
        while (before > 0 && breakOf(value[before - 1]) && !shownText(value[before])) before--
      const bare = isInserted(value[before]?.field) && !shownText(value[before])
      const gap = bare ? '' : (places.get(String(block.field))?.gap ?? '')
      const last = index === value.length - 1 || starts(index + 1)
      return [String(block.field), { first: starts(index), last, gap }]
    }),
  )
}
/** What is accepted. Until a suggested break is, the text after it still belongs to the field before. */
export function project(value: Value, places: Places = new Map()) {
  const fields: Fields = {}
  const authored = new Map<string, Authored>()
  const pending = new Set<string>()
  let bullet: Break | undefined
  let before = ''
  const lines = linesOf(value, places)
  for (const [index, block] of value.entries()) {
    if (typeof block.field !== 'string') continue
    const field = block.field
    const added = bullet
    if (added) {
      let text = shownText(block)
      for (const next of value.slice(index + 1)) {
        const line = lines.get(String(next.field))!
        if (line.first) break
        text += line.gap + shownText(next)
      }
      pending.add(added.id)
      authored.set(added.id, { field, added: text, removed: '', bullet: true })
      fields[field] = ''
    } else {
      if (isInserted(before) && !isInserted(field) && sameBullet(places, before, field))
        fields[before] ||= onlyStarts
      before = field
    }
    bullet = breakOf(block)
    fields[before] = added ? fields[before] : ''
    fields[before] += block.children
      .map((leaf) => {
        const proposal = getInlineSuggestionData(leaf)
        if (proposal) {
          pending.add(proposal.id)
          if (proposal.userId === 'local' && !authored.get(proposal.id)?.bullet) {
            const { reused } = proposal as { reused?: ReusedLine }
            const item = authored.get(proposal.id) ?? { field, added: '', removed: '', reused }
            if (proposal.type === 'insert') item.added += leaf.text
            if (proposal.type === 'remove') item.removed += leaf.text
            authored.set(proposal.id, item)
          }
        }
        return proposal?.type === 'insert' ? '' : leaf.text
      })
      .join('')
  }
  const blocked = Object.values(fields).some((text) => /\[\[|\]\]/.test(text))
  return { fields, pending, blocked, authored }
}

/** Takes the reviewer's marks off the text where their suggestion is no longer shown. */
export function withoutMarks(value: Value, shown: ReadonlySet<string>): Value {
  return value.map((block) => {
    if (typeof block.field !== 'string') return block
    const children = (block.children as TText[]).flatMap((leaf) => {
      const gone = Object.entries(leaf).find(([key, mark]) => {
        const { id, userId: by } = (mark ?? {}) as { id?: string; userId?: string }
        return key.startsWith(getSuggestionKey('')) && by === userId && !shown.has(id!)
      })
      if (!gone) return [leaf]
      if ((gone[1] as { type: string }).type === 'insert') return []
      const { [gone[0]]: _mark, suggestion: _flag, ...kept } = leaf
      const others = Object.keys(kept).some((name) => name.startsWith(getSuggestionKey('')))
      return [(others ? { ...kept, suggestion: true } : kept) as TText]
    })
    return { ...block, children: children.length ? children : [{ text: '' }] }
  })
}

/**
 * The person's own open changes, put in a document that was made anew, such as for the assistant's
 * next suggestions. A line that says something else by now keeps none. Where they changed the line
 * itself, theirs stands in place of the assistant's.
 */
export function carryOwn(fresh: Value, old: Value): Value {
  const saved = project(fresh).fields
  const groups = new Map<unknown, Value>()
  let group: Value = []
  for (const block of withoutMarks(old, new Set())) {
    if (!breakOf(group.at(-1))) groups.set(block.field, (group = []))
    group.push(block)
  }
  return fresh.flatMap((block) => {
    const field = String(block.field)
    const own = groups.get(field)
    if (!own) return [block]
    const { fields, authored } = project(own)
    const [first, ...added] = own
    if (!authored.size || fields[field] !== saved[field]) return [block]
    if (added.some((each) => String(each.field) in saved)) return [block]
    const onlyAdds =
      !first.children.some((leaf) => getInlineSuggestionData(leaf)) &&
      first.children.map(({ text }) => text).join('') === saved[field]
    return onlyAdds ? [{ ...block, suggestion: first.suggestion }, ...added] : own
  })
}

export function resolveSuggestions(editor: SlateEditor, ids: string[], accept: boolean) {
  const transform = accept ? acceptSuggestion : rejectSuggestion
  editor.tf.withNewBatch(() => {
    for (const id of ids) {
      const at = accept ? -1 : editor.children.findIndex((block) => breakOf(block)?.id === id)
      const kept = at >= 0 && {
        field: editor.children[at].field,
        suggestion: editor.children[at + 1]?.suggestion,
      }
      transform(editor, {
        keyId: getSuggestionKey(id),
        suggestionId: id,
        userId,
        type: 'replace',
        createdAt: new Date(1),
      })
      // Both are one bullet again: the first one's field, and the break after the second.
      if (kept) editor.tf.setNodes(kept, { at: [at] })
    }
  })
}
