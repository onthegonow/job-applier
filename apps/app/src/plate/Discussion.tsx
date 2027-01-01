import { createContext, useContext, useState } from 'react'
import { TextApi, type TRange } from 'platejs'
import {
  createPlatePlugin,
  PlateLeaf,
  useEditorRef,
  usePluginOption,
  type PlateLeafProps,
} from 'platejs/react'
import { getCommentKey } from '@platejs/comment'
import { CommentPlugin } from '@platejs/comment/react'
import { useAttribution } from '@/components/editor/Attribution'
import { useDraft } from '@/lib/draft'
import { SuggestionPlugin } from '@platejs/suggestion/react'
import { Button } from '@project/blocks/ui/button'
import { Textarea } from '@project/blocks/ui/textarea'
import { Popover, PopoverTrigger, PopoverContent } from '@project/blocks/ui/popover'
import { MessageSquarePlus, MessageSquareText } from 'lucide-react'
import { asI18n, m } from '@/i18n/messages'
import type { Reason } from './decisions'
import { reasons } from './reasons'

// Plate @plate/discussion-kit stores thread data in plugin options. The lab
// has one local author and uses the existing requirement gutter for threads.
/** What was written just now, for the record of comments. */
type Written = { thread: string; quote?: string; body: string }
export const DiscussionSave = createContext<
  ((threads: Discussion[], written?: Written) => void) | undefined
>(undefined)
export type Discussion = {
  id: string
  quote?: string
  comments: string[]
  suggestion?: boolean
  reason?: Reason
}
export const discussionPlugin = createPlatePlugin({
  key: 'discussion',
  options: { currentUserId: 'local', discussions: [] as Discussion[] },
})
export const comments = CommentPlugin.withComponent((props: PlateLeafProps) => (
  <PlateLeaf
    {...props}
    className="bg-score-fair text-score-ink underline decoration-priority group-data-[mode=viewing]/editor:bg-transparent group-data-[mode=viewing]/editor:no-underline"
  />
))
/** Why the person turns a suggestion down. Choosing none still rejects. */
function RejectWithReason({ id, onReject }: { id: string; onReject: () => void }) {
  const editor = useEditorRef()
  const save = useContext(DiscussionSave)
  const all = usePluginOption(discussionPlugin, 'discussions')
  const thread = all.find((d) => d.id === id)
  function choose(reason: Reason) {
    const next = { ...thread, id, comments: thread?.comments ?? [], suggestion: true }
    next.reason = thread?.reason === reason ? undefined : reason
    const threads = thread ? all.map((d) => (d === thread ? next : d)) : [next, ...all]
    editor.setOption(discussionPlugin, 'discussions', threads)
    save?.(threads)
  }
  return (
    <div role="group" aria-label={m.lab__reasons()} className="grid gap-2 border-t pt-2">
      <span className="text-xs text-muted-foreground">{m.lab__reasons()}</span>
      <div className="flex flex-wrap gap-1">
        {Object.entries(reasons).map(([reason, label]) => (
          <Button
            key={reason}
            size="sm"
            variant={thread?.reason === reason ? 'default' : 'outline'}
            aria-pressed={thread?.reason === reason}
            onClick={() => choose(reason as Reason)}
          >
            {label()}
          </Button>
        ))}
      </div>
      <Button size="sm" variant="outline" onClick={onReject}>
        {m.lab__reject()}
      </Button>
    </div>
  )
}
export function CommentComposer({
  replyTo,
  show,
  onReject,
}: {
  replyTo?: string
  show?: () => void
  onReject?: () => void
}) {
  const editor = useEditorRef()
  const save = useContext(DiscussionSave)
  const [open, setOpen] = useState(false)
  const { paneKey } = useAttribution()
  // Posting adds it to the document. Until then it outlasts a reload, without the marked words.
  const { draft, edit, saved } = useDraft<{ text: string }>(
    paneKey + ':comment:' + (replyTo ?? 'new'),
  )
  const text = draft?.text ?? ''
  const [range, setRange] = useState<TRange | null>(null)
  const label = replyTo ? m.lab__reply() : m.lab__comment()
  function capture() {
    setRange(null)
    const selection = window.getSelection()
    if (
      !replyTo &&
      selection &&
      !selection.isCollapsed &&
      selection.anchorNode &&
      editor.api.hasDOMNode(selection.anchorNode)
    ) {
      setRange(
        editor.api.toSlateRange(selection, { exactMatch: false, suppressThrow: true }) ?? null,
      )
    }
  }
  const quote = open && range ? editor.api.string(range) : undefined
  function submit() {
    if (!text.trim()) return
    const all = editor.getOption(discussionPlugin, 'discussions')
    const id = replyTo ?? crypto.randomUUID()
    const at = range
    if (at) {
      editor.getApi(SuggestionPlugin).suggestion.withoutSuggestions(() =>
        editor.tf.withNewBatch(() => {
          editor.tf.setNodes(
            { comment: true, [getCommentKey(id)]: true },
            { at, match: TextApi.isText, split: true },
          )
        }),
      )
    }
    const next = all.some((d) => d.id === id)
      ? all.map((d) => (d.id === id ? { ...d, comments: [...d.comments, text.trim()] } : d))
      : [{ id, quote, comments: [text.trim()], suggestion: !!replyTo }, ...all]
    editor.setOption(discussionPlugin, 'discussions', next)
    save?.(next, { thread: id, quote, body: text.trim() })
    setRange(null)
    saved({ text })
    setOpen(false)
    show?.()
  }
  if (!save) return null
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          variant={replyTo ? 'ghost' : 'outline'}
          size="sm"
          onPointerDown={capture}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') capture()
          }}
        >
          <MessageSquarePlus />
          {label}
        </Button>
      </PopoverTrigger>
      <PopoverContent>
        {quote && <p className="line-clamp-2 text-sm text-muted-foreground">{asI18n(quote)}</p>}
        <Textarea
          aria-label={label}
          value={text}
          onChange={(event) => edit({ text: event.target.value })}
        />
        <Button disabled={!text.trim()} onClick={submit}>
          {replyTo ? m.lab__postReply() : m.lab__post()}
        </Button>
        {replyTo && onReject && (
          <RejectWithReason
            id={replyTo}
            onReject={() => {
              submit()
              setOpen(false)
              onReject()
            }}
          />
        )}
      </PopoverContent>
    </Popover>
  )
}
function Messages({ thread }: { thread: Discussion }) {
  return (
    <div className="grid gap-1 text-sm">
      {thread.comments.map((text, index) => (
        <p key={index} className="rounded-md bg-muted p-2 whitespace-pre-wrap wrap-anywhere">
          {asI18n(text)}
        </p>
      ))}
    </div>
  )
}
export function Replies({ id, onReject }: { id: string; onReject?: () => void }) {
  const thread = usePluginOption(discussionPlugin, 'discussions').find((d) => d.id === id)
  return (
    <>
      {thread && <Messages thread={thread} />}
      {thread?.reason && (
        <p className="text-xs text-muted-foreground">
          {m.lab__because({ reason: reasons[thread.reason]() })}
        </p>
      )}
      <CommentComposer replyTo={id} onReject={onReject} />
    </>
  )
}
export function DiscussionList({ pending }: { pending: number }) {
  const editor = useEditorRef()
  const all = usePluginOption(discussionPlugin, 'discussions')
  const threads = all.filter((d) => !d.suggestion)
  return (
    <>
      <h2 className="flex items-center gap-2 font-semibold">
        <MessageSquareText className="size-4" />
        {m.changes__count({ count: pending + threads.length })}
      </h2>
      {threads.map((thread) => (
        <div key={thread.id} className="rounded-md border p-2">
          {thread.quote && (
            <Button
              size="comment"
              variant="ghost"
              onClick={() => {
                const entry = editor.getApi(CommentPlugin).comment.node({ id: thread.id, at: [] })
                if (entry) editor.api.toDOMNode(entry[0])?.scrollIntoView({ block: 'center' })
              }}
            >
              <span className="line-clamp-2">{asI18n(thread.quote)}</span>
            </Button>
          )}
          <Replies id={thread.id} />
        </div>
      ))}
    </>
  )
}
