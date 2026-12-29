import { createContext, useContext, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  Plate,
  ParagraphPlugin,
  PlateElement,
  PlateLeaf,
  usePlateEditor,
  type PlateElementProps,
  type PlateLeafProps,
} from 'platejs/react'
import { getInlineSuggestionData } from '@platejs/suggestion'
import { SuggestionPlugin } from '@platejs/suggestion/react'
import {
  FileText,
  Eye,
  Pen,
  PencilLine,
  ChevronDown,
  Check,
  X,
  MessageSquareText,
} from 'lucide-react'
import { Editor, EditorContainer } from '@project/blocks/ui/editor'

import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
} from '@project/blocks/ui/dropdown-menu'
import { cn } from '@project/blocks/lib/utils'
import { Button } from '@project/blocks/ui/button'
import { Card } from '@project/blocks/ui/card'
import { HistoryButtons } from '@/components/editor/HistoryButtons'
import { asI18n, m } from '@/i18n/messages'
import { useSearch } from '@tanstack/react-router'
import { focused, useLanding } from '@/lib/landing'
import { usePaneOpen } from '@/lib/pane'
import { markPrompts } from '@/lib/passages'
import { printedPages } from '@/lib/pages'
import {
  type Discussion,
  DiscussionSave,
  CommentComposer,
  DiscussionList,
  Replies,
  discussionPlugin,
  comments,
} from './Discussion'
import { decided, type Decided } from './decisions'
import { fixedFields, templateLines, type Place } from './fields'
import type { Value } from 'platejs'
import type { AnnotationInput } from '../../../../packages/functions/src/job-applier/annotations.schemas'
import type { Suggestion } from './suggestion'
import { makeDocument, project, resolveSuggestions } from './model'

type LineStyle = { className: string; lead?: string; end?: string; joined?: boolean }
const Styles = createContext(new Map<string, LineStyle>())
/**
 * Fields stay separate blocks in the document. Those of one template line are laid out inline, so
 * they wrap as one text. The page keeps room for bullets beside its text: `-ms-5` leaves it.
 */
function lineStyle(el: HTMLElement, { first, last, gap, wide }: Place): LineStyle {
  const weight = el.closest('strong,b') ? 'font-bold' : ''
  const bullet = !!el.closest('li')
  const text = el.closest('h1')
    ? 'text-3xl font-semibold tracking-tight'
    : el.closest('.headline')
      ? 'font-semibold text-primary'
      : el.closest('header')
        ? 'text-xs text-muted-foreground'
        : bullet || el.closest('p')
          ? ''
          : el.closest('article')
            ? el.closest('h2,h3,h4')
              ? 'font-semibold'
              : ''
            : 'text-xs font-semibold uppercase tracking-wide text-primary'
  const heading = !el.closest('h1,.headline,header,li,p,article')
  // Drawn as text, because an inline block has no list marker.
  const dot =
    'before:-ms-5 before:inline-block before:w-5 before:text-lg before:leading-none before:font-normal'
  if (first && last)
    return {
      lead: bullet ? '•' : undefined,
      className: cn(
        text,
        weight,
        bullet ? [dot, 'py-0.5'] : '-ms-5',
        !bullet && el.closest('p') && 'mt-1',
        !el.closest('header,li,p') && el.closest('article') && 'mt-2.5',
        heading && 'mt-4',
      ),
    }
  return {
    className: cn(
      'inline [&_[data-slate-zero-width]_br]:hidden',
      text,
      weight,
      !bullet && '-start-5',
      wide && 'before:me-2',
      first && 'before:inline-block',
      first && bullet && [dot, 'before:py-1'],
      first && !bullet && el.closest('p') && 'before:pt-1',
      first && !el.closest('header,li,p') && el.closest('article') && 'before:pt-2.5',
      first && heading && 'before:pt-4',
    ),
    // A character without width gives the space above a line its height.
    lead: first ? (bullet ? '•' : '\u200b') : gap,
    end: last ? '\n' : undefined,
    joined: true,
  }
}
function layout(html: string) {
  const template = new DOMParser().parseFromString(html, 'text/html')
  const slots = Array.from(template.querySelectorAll<HTMLElement>('[data-field]'))
  const order = slots.map((el) => el.dataset.field!)
  // The server adds a bullet only after one that holds a single slot.
  const bullets = new Set(
    slots
      .filter((el) => el.parentElement?.matches('li') && el.parentElement.childNodes.length === 1)
      .map((el) => el.dataset.field!),
  )
  const places = templateLines(template)
  const styles = new Map(
    slots.map((el) => [el.dataset.field!, lineStyle(el, places.get(el.dataset.field!)!)]),
  )
  return { template, order, styles, bullets, places }
}
function Field(props: PlateElementProps) {
  const styles = useContext(Styles)
  const field = String(props.element.field)
  const line = styles.get(field.split('b')[0])
  return (
    <PlateElement
      {...props}
      attributes={{
        ...props.attributes,
        'data-field': field,
        'data-lead': line?.lead,
        'data-end': line?.end,
        'data-joined': line?.joined,
      }}
      className={line?.className ?? 'mb-4 text-base'}
    />
  )
}
function Edit(props: PlateLeafProps) {
  const change = getInlineSuggestionData(props.leaf)
  if (change?.type === 'insert' && change.userId === 'reviewer' && props.leaf.text.includes('[['))
    return <PlateLeaf {...props} className="hidden" />
  return (
    <PlateLeaf
      {...props}
      as={change?.type === 'remove' ? 'del' : 'ins'}
      className={
        change?.type === 'remove' ? 'bg-score-low text-score-ink' : 'bg-score-high text-score-ink'
      }
    />
  )
}
export function preview(template: Document, fields: Record<string, string>) {
  const copy = template.cloneNode(true) as Document
  for (const slot of copy.querySelectorAll<HTMLElement>('[data-field]')) {
    if (/^t\d+b\d+$/.test(slot.dataset.field ?? '')) slot.closest('li')?.remove()
  }
  for (const field of Object.keys(fields).sort().reverse()) {
    if (!/^t\d+b\d+$/.test(field)) continue
    const anchor = copy.querySelector('[data-field="' + field.split('b')[0] + '"]')?.closest('li')
    if (!anchor) continue
    const extra = anchor.cloneNode(true) as HTMLElement
    extra.querySelector('[data-field]')?.setAttribute('data-field', field)
    anchor.after(extra)
  }
  for (const slot of copy.querySelectorAll<HTMLElement>('[data-field]'))
    slot.textContent = fields[slot.dataset.field!] ?? ''
  // As in the PDF, a bullet without text leaves no dot.
  for (const bullet of copy.querySelectorAll('li'))
    bullet.style.display = bullet.textContent?.trim() ? '' : 'none'
  copy
    .querySelectorAll('a,script')
    .forEach((node) => (node.tagName === 'SCRIPT' ? node.remove() : node.removeAttribute('href')))
  return copy.documentElement.outerHTML
}
export type { Suggestion }
type LiveChange = Pick<Suggestion, 'field' | 'text'> & Partial<Suggestion>
export function resumeSuggestions(
  changes: LiveChange[],
  fields: Record<string, string>,
  run: string,
  resolved?: Record<string, string>,
): Suggestion[] {
  return changes.flatMap((c) => {
    if (
      !Object.hasOwn(fields, c.field) ||
      resolved?.[c.field] === run ||
      (fields[c.field] === c.text && !c.placeholder)
    )
      return []
    return [{ ...c, reason: c.reason ?? '', requirementIds: c.requirementIds ?? [] }]
  })
}
export type PlateSnapshot = {
  value: Value
  fields: Record<string, string>
  pending: string[]
  discussions: Discussion[]
  decided: Decided
}
export type Entry = NonNullable<
  NonNullable<(typeof AnnotationInput)['_output']['save']>['entries']
>[number]
type Props = {
  kind: 'resume' | 'letter'
  fields: Record<string, string>
  changes: Suggestion[]
  requirements: { id: string; text: string }[]
  html?: string
  initial?: Pick<PlateSnapshot, 'value' | 'discussions'>
  onSave: (snapshot: PlateSnapshot) => void
  /** What was said or decided, for the record. It comes before the save it belongs to. */
  onRecord?: (entries: Entry[]) => void
  onSelect?: (ids: string[]) => void
  locked?: boolean
  /** Whether the PDF view is open, for a page that keeps it while the document reloads. */
  print?: boolean
  onPrint?: (print: boolean) => void
  /** The rules behind each suggestion, by field. */
  shaped?: { baseline: boolean; fields: Record<string, string[]> }
}
export function PlateWorkspace({
  kind,
  fields: input,
  changes: proposals,
  html,
  requirements,
  initial,
  onSave,
  onRecord,
  onSelect,
  locked = false,
  print: printing,
  onPrint,
  shaped,
}: Props) {
  const { template, order, styles, bullets, places } = useMemo(() => layout(html ?? ''), [html])
  const [value, setValue] = useState(
    () => initial?.value ?? makeDocument(input, proposals, order.length ? order : undefined),
  )
  const { pending, fields, blocked, authored } = useMemo(() => project(value), [value])
  const [mode, setMode] = useState(pending.size ? 'suggestion' : 'editing')
  const [showComments, toggleComments] = usePaneOpen('plate:' + kind + ':comments', true)
  const [ownPrint, setOwnPrint] = useState(false)
  const print = printing ?? ownPrint
  const setPrint = onPrint ?? setOwnPrint
  const modes = [
    { value: 'editing', label: m.lab__editing(), icon: Pen },
    { value: 'suggestion', label: m.lab__suggesting(), icon: PencilLine },
    { value: 'viewing', label: m.lab__viewing(), icon: Eye },
  ]
  const readOnly = locked || mode === 'viewing' || print
  const chosen = modes.find((opt) => opt.value === mode)!
  const [selected, select] = useState('')
  const editor = usePlateEditor({
    plugins: [
      ParagraphPlugin.withComponent(Field),
      comments,
      discussionPlugin.configure({
        options: { discussions: initial?.discussions ?? [] },
      }),
      SuggestionPlugin.configure({
        options: { currentUserId: 'local', isSuggesting: mode === 'suggestion' },
      }).withComponent(Edit),
      fixedFields(bullets, places),
    ],
    value,
  })
  const changes: (Suggestion & { id: string })[] = proposals
    .filter((c) => pending.has(c.field))
    .map((c) => ({ ...c, id: c.field }))
  for (const [id, { field, added, removed }] of authored) {
    changes.push({
      id,
      field,
      text: added || removed,
      requirementIds: [],
      reason:
        added && removed
          ? m.lab__replacement({ removed })
          : added
            ? m.lab__inserted()
            : m.lab__removed(),
    })
  }
  const active = changes.find((c) => c.id === selected)
  const activeField = active?.field
  const refs = useRef<HTMLDivElement>(null)
  // Saves are debounced, so one save can carry several clicks.
  const clicks = useRef<Decided>({})
  const opened = useRef(new Set<string>())
  function save(next: Value, discussions = editor.getOption(discussionPlugin, 'discussions')) {
    if (locked) return
    const projection = project(next)
    onSave({
      value: next,
      discussions,
      fields: projection.fields,
      pending: [...projection.pending],
      decided: clicks.current,
    })
  }
  function choose(id: string) {
    select(id)
    if (id) opened.current.add(id)
    onSelect?.(changes.find((c) => c.id === id)?.requirementIds ?? [])
  }
  // A link from the Needs-you list names one change by its number in this list.
  const asked = focused(useSearch({ from: '/app' }).focus, 'change')
  const wanted = asked ? changes[Number(asked) - 1]?.id : undefined
  const landing = useLanding(asked, !!wanted, () => {
    if (!wanted) return
    toggleComments(true)
    choose(wanted)
  })
  useLayoutEffect(() => {
    markPrompts(document)
  }, [value, mode, print])
  useLayoutEffect(() => {
    const root = refs.current
    root?.querySelectorAll('[data-active]').forEach((node) => node.removeAttribute('data-active'))
    if (!activeField) return
    const field = root?.querySelector('[data-field="' + CSS.escape(activeField) + '"]')
    field?.setAttribute('data-active', '')
    field?.scrollIntoView({ block: 'center' })
    root?.querySelector('[data-linked]')?.scrollIntoView({ block: 'nearest' })
  }, [activeField, mode, print])
  function decide(ids: string[], accept: boolean) {
    const threads = editor.getOption(discussionPlugin, 'discussions')
    clicks.current = {
      ...clicks.current,
      ...decided(ids, accept, proposals, opened.current, threads),
    }
    // Decisions on the assistant's suggestions are recorded with the résumé's own save.
    onRecord?.(
      ids.flatMap((id) => {
        const own = authored.get(id)
        if (!own) return []
        const kind = accept ? ('accept' as const) : ('reject' as const)
        const text = { before: own.removed, after: own.added }
        return [{ id: crypto.randomUUID(), kind, thread: id, ...text }]
      }),
    )
    editor
      .getApi(SuggestionPlugin)
      .suggestion.withoutSuggestions(() => resolveSuggestions(editor, ids, accept))
    choose('')
  }
  return (
    <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col gap-2">
      <Styles.Provider value={styles}>
        <DiscussionSave.Provider
          value={
            locked
              ? undefined
              : (threads, written) => {
                  if (written)
                    onRecord?.([{ id: crypto.randomUUID(), kind: 'comment', ...written }])
                  save(editor.children, threads)
                }
          }
        >
          <Plate
            editor={editor}
            readOnly={readOnly}
            onValueChange={({ value }) => {
              setValue(value)
              save(value)
            }}
          >
            <Card variant="panel" className="flex-row flex-wrap items-center">
              <HistoryButtons
                disabled={readOnly}
                revert={(redo) => (redo ? editor.tf.redo() : editor.tf.undo())}
              />
              {/* Plate @plate/mode-toolbar-button with shared shadcn menu controls. */}
              {!locked && (
                <DropdownMenu modal={false}>
                  <DropdownMenuTrigger asChild>
                    <Button size="sm" variant="outline">
                      <chosen.icon />
                      {chosen.label}
                      <ChevronDown />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="start">
                    <DropdownMenuRadioGroup
                      value={mode}
                      onValueChange={(next) => {
                        editor.setOption(SuggestionPlugin, 'isSuggesting', next === 'suggestion')
                        setMode(next)
                        setPrint(false)
                      }}
                    >
                      {modes.map(({ label, value, icon: Icon }) => (
                        <DropdownMenuRadioItem key={value} value={value}>
                          <Icon />
                          {label}
                        </DropdownMenuRadioItem>
                      ))}
                    </DropdownMenuRadioGroup>
                  </DropdownMenuContent>
                </DropdownMenu>
              )}
              <Button
                size="sm"
                variant="outline"
                aria-pressed={showComments}
                onClick={() => toggleComments(!showComments)}
              >
                <MessageSquareText />
                {showComments ? m.lab__hide() : m.lab__show()}
              </Button>
              <CommentComposer show={() => toggleComments(true)} />
              {kind === 'resume' && html && (
                <Button
                  size="sm"
                  variant="outline"
                  aria-pressed={print}
                  onClick={() => setPrint(!print)}
                >
                  {print ? <PencilLine /> : <FileText />}
                  {print ? m.lab__back() : m.lab__print()}
                </Button>
              )}
              {blocked && (
                <span
                  role="status"
                  className="ms-auto rounded-md bg-score-fair px-2 py-1 text-xs text-score-ink"
                >
                  {m.lab__blocked()}
                </span>
              )}
            </Card>
            <div
              ref={refs}
              className={
                showComments
                  ? 'grid min-h-0 flex-1 grid-cols-3 gap-2'
                  : 'grid min-h-0 flex-1 grid-cols-1'
              }
            >
              <Card
                variant="panel"
                className={
                  showComments
                    ? 'col-span-2 min-h-0 min-w-0 overflow-hidden'
                    : 'min-h-0 min-w-0 overflow-hidden'
                }
              >
                {print ? (
                  <iframe
                    sandbox="allow-same-origin"
                    title={m.lab__print()}
                    className="size-full border-0"
                    srcDoc={preview(template, fields)}
                    onLoad={(e) => {
                      const doc = e.currentTarget.contentDocument
                      if (doc) {
                        // Sets the paper's width, so that lines break as in the PDF.
                        printedPages(doc, html ?? '')
                        doc.documentElement.style.zoom = String(e.currentTarget.clientWidth / 816)
                        markPrompts(doc)
                      }
                    }}
                  />
                ) : (
                  <EditorContainer data-plate-scroll="" variant="default" className="h-full">
                    <Editor
                      variant={order.length ? 'resume' : 'document'}
                      aria-label={m.lab__editor()}
                      data-mode={mode}
                    />
                  </EditorContainer>
                )}
              </Card>
              {showComments && (
                <Card variant="panel" className="min-h-0 min-w-0 overflow-auto">
                  {landing.done && (
                    <p role="status" className="text-sm text-muted-foreground">
                      {m.out__alreadyDone()}
                    </p>
                  )}
                  <DiscussionList pending={changes.length} />
                  {changes.length ? (
                    <>
                      {!readOnly && (
                        <div className="flex flex-wrap gap-2">
                          <Button
                            size="sm"
                            variant="success"
                            onClick={() => decide([...pending], true)}
                          >
                            {m.lab__acceptAll()}
                          </Button>
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => decide([...pending], false)}
                          >
                            {m.lab__rejectAll()}
                          </Button>
                        </div>
                      )}
                      <p className="text-xs text-muted-foreground">{m.lab__guidance()}</p>
                      {shaped?.baseline && (
                        <p className="text-xs text-muted-foreground">{m.rules__baseline()}</p>
                      )}
                    </>
                  ) : (
                    <p className="text-sm">{m.changes__emptyReview()}</p>
                  )}
                  {changes.map(({ id, text, reason, requirementIds, placeholder, example }, i) => (
                    <div className="relative" key={id}>
                      <Button
                        ref={id === wanted ? landing.ref : undefined}
                        variant="outline"
                        size="comment"
                        aria-pressed={id === selected}
                        onClick={() => choose(id === selected ? '' : id)}
                      >
                        <span className="min-h-5 pe-16 text-xs text-muted-foreground">
                          {m.changes__number({ number: i + 1 })}
                        </span>
                        <span className="font-semibold">{asI18n(text)}</span>
                        <span>{asI18n(reason)}</span>
                        {!authored.has(id) &&
                          shaped?.fields[id]?.map((rule) => (
                            <span key={rule} className="text-xs text-muted-foreground">
                              {m.rules__shaped({ rule })}
                            </span>
                          ))}
                        {!!placeholder && (
                          <span className="rounded bg-score-fair p-1 text-score-ink">
                            {m.changes__prompt({ prompt: placeholder })}
                          </span>
                        )}
                        {!!example && (
                          <span className="rounded bg-muted p-2 text-xs">
                            <strong>{m.changes__example()}</strong> {asI18n(example)}
                          </span>
                        )}
                        <span className="flex flex-wrap gap-1">
                          {requirementIds.map((id) => (
                            <span key={id} className="rounded bg-muted px-1.5 py-0.5 text-xs">
                              {m.changes__requirement({
                                number: requirements.findIndex((r) => r.id === id) + 1,
                              })}
                            </span>
                          ))}
                        </span>
                      </Button>
                      <Replies
                        id={id}
                        onReject={
                          kind === 'resume' && !readOnly && !authored.has(id)
                            ? () => decide([id], false)
                            : undefined
                        }
                      />
                      {!readOnly && (
                        <div className="absolute end-1 top-1 flex">
                          <Button
                            size="icon-sm"
                            variant="ghost"
                            aria-label={m.changes__accept({ number: i + 1 })}
                            onClick={() => decide([id], true)}
                          >
                            <Check className="text-filled" />
                          </Button>
                          <Button
                            size="icon-sm"
                            variant="ghost"
                            aria-label={m.changes__reject({ number: i + 1 })}
                            onClick={() => decide([id], false)}
                          >
                            <X className="text-destructive" />
                          </Button>
                        </div>
                      )}
                    </div>
                  ))}
                </Card>
              )}
            </div>
          </Plate>
        </DiscussionSave.Provider>
      </Styles.Provider>
    </div>
  )
}
