import {
  acceptSuggestion,
  rejectSuggestion,
  getSuggestionKey,
  getInlineSuggestionData,
} from '@platejs/suggestion'
import type { SlateEditor, Value, TText } from 'platejs'
import { diffWordsWithSpace } from 'diff'
import type { ReusedLine } from '../lib/line-targets'
import type { Suggestion } from './suggestion'

type Fields = Record<string, string>
const userId = 'reviewer'

export function makeDocument(
  fields: Fields,
  changes: Suggestion[],
  order = Object.keys(fields),
): Value {
  return order.map((field) => {
    const before = fields[field] ?? ''
    const change = changes.find((c) => c.field === field)
    const children: TText[] = []
    if (change) {
      const key = getSuggestionKey(field)
      for (const part of diffWordsWithSpace(before, change.text)) {
        if (part.added || part.removed)
          children.push({
            text: part.value,
            suggestion: true,
            [key]: { id: field, type: part.removed ? 'remove' : 'insert', userId, createdAt: 1 },
          })
        else children.push({ text: part.value })
      }
      if (change.placeholder)
        children.push({
          text: ' [[' + change.placeholder.replace(/[[\]]/g, '').trim() + ']]',
          suggestion: true,
          [key]: { id: field, type: 'insert', userId, createdAt: 1 },
        })
    }
    return { type: 'p', field, children: children.length ? children : [{ text: before }] }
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

type Authored = { field: string; added: string; removed: string; reused?: ReusedLine }
export function project(value: Value) {
  const fields: Fields = {}
  const authored = new Map<string, Authored>()
  const pending = new Set<string>()
  for (const block of value) {
    if (typeof block.field !== 'string') continue
    const field = block.field
    fields[field] = block.children
      .map((leaf) => {
        const proposal = getInlineSuggestionData(leaf)
        if (proposal) {
          pending.add(proposal.id)
          if (proposal.userId === 'local') {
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

/** Takes the reviewer's marks off the lines whose suggestion is no longer shown. */
export function withoutMarks(value: Value, shown: ReadonlySet<string>): Value {
  return value.map((block) => {
    if (typeof block.field !== 'string' || shown.has(block.field)) return block
    const key = getSuggestionKey(block.field)
    const children = (block.children as TText[]).flatMap((leaf) => {
      const mark = leaf[key] as { type: string; userId: string } | undefined
      if (mark?.userId !== userId) return [leaf]
      if (mark.type === 'insert') return []
      const { [key]: _mark, suggestion: _flag, ...kept } = leaf
      const others = Object.keys(kept).some((name) => name.startsWith(getSuggestionKey('')))
      return [(others ? { ...kept, suggestion: true } : kept) as TText]
    })
    return { ...block, children: children.length ? children : [{ text: '' }] }
  })
}

export function resolveSuggestions(editor: SlateEditor, fields: string[], accept: boolean) {
  const transform = accept ? acceptSuggestion : rejectSuggestion
  editor.tf.withNewBatch(() => {
    for (const id of fields)
      transform(editor, {
        keyId: getSuggestionKey(id),
        suggestionId: id,
        userId,
        type: 'replace',
        createdAt: new Date(1),
      })
  })
}
