import { createPlatePlugin } from 'platejs/react'
import { SuggestionPlugin } from '@platejs/suggestion/react'
import { getInlineSuggestionData } from '@platejs/suggestion'
import { nextBulletKey } from '../lib/resume-bullets'

// Keep the template's stable field IDs. Pending changes are resolved only
// by the review controls and crossing into a second field is never destructive.
export function fixedFields(bullets: Set<string>) {
  return createPlatePlugin({ key: 'resumeFields' }).overrideEditor(
    ({
      editor,
      tf: {
        insertText,
        deleteFragment,
        deleteBackward,
        deleteForward,
        insertBreak,
        setNodes,
        removeNodes,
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
      return {
        transforms: {
          insertText(text, options) {
            const row = selected()
            if (!row) return
            if (
              !editor.getOption(SuggestionPlugin, 'isSuggesting') &&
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
          },
          deleteBackward(unit) {
            const row = selected()
            if (!row) return
            if (!editor.api.isStart(row.selection.anchor, [row.index])) return deleteBackward(unit)
            if (
              !editor.getOption(SuggestionPlugin, 'isSuggesting') &&
              row.field.includes('b') &&
              editor.api.string([row.index]) === ''
            )
              removeNodes({ at: [row.index] })
          },
          deleteForward(unit) {
            const row = selected()
            if (row && !editor.api.isEnd(row.selection.anchor, [row.index])) deleteForward(unit)
          },
          insertBreak() {
            const row = selected()
            if (!row) return
            if (
              editor.getOption(SuggestionPlugin, 'isSuggesting') ||
              !bullets.has(row.field.split('b')[0])
            )
              return insertText('\n')
            const next = nextBulletKey(
              row.field,
              editor.children[row.index + 1]?.field as string | undefined,
            )
            editor.tf.withNewBatch(() => {
              insertBreak()
              setNodes({ field: next }, { at: [row.index + 1] })
            })
          },
          insertData(data) {
            if (selected()) insertText(data.getData('text/plain'))
          },
        },
      }
    },
  )
}
