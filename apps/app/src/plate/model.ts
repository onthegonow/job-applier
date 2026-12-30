import {
  acceptSuggestion,
  rejectSuggestion,
  getSuggestionKey,
  getInlineSuggestionData,
} from '@platejs/suggestion'
import type { SlateEditor, Value, TText } from 'platejs'
import { diffWordsWithSpace } from 'diff'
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

export function project(value: Value) {
  const fields: Fields = {}
  const authored = new Map<string, { field: string; added: string; removed: string }>()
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
            const item = authored.get(proposal.id) ?? { field, added: '', removed: '' }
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
