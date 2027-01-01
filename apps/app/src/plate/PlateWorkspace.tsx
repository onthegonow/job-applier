import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import {
  Plate,
  ParagraphPlugin,
  PlateElement,
  PlateLeaf,
  useEditorRef,
  useEditorSelector,
  usePlateEditor,
  type PlateElementProps,
  type PlateLeafProps,
} from 'platejs/react'
import { getInlineSuggestionData } from '@platejs/suggestion'
import { SuggestionPlugin } from '@platejs/suggestion/react'
import {
  Eye,
  ListPlus,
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
import { flushSync } from 'react-dom'
import { cn } from '@project/blocks/lib/utils'
import { Button } from '@project/blocks/ui/button'
import { Card } from '@project/blocks/ui/card'
import { HistoryButtons } from '@/components/editor/HistoryButtons'
import { asI18n, m } from '@/i18n/messages'
import { useSearch } from '@tanstack/react-router'
import { focused, useLanding } from '@/lib/landing'
import { setLineTarget } from '@/lib/line-targets'
import { useViewOpen } from '@/lib/views'
import { Reused } from '@/components/Reused'
import { Hint } from '@/components/Hint'
import { markPrompts } from '@/lib/passages'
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
import { fixedFields, templateLines } from './fields'
import { goesOn, type Place, type Places } from '@/lib/resume-bullets'
import type { TText, Value } from 'platejs'
import type { AnnotationInput } from '../../../../packages/functions/src/job-applier/annotations.schemas'
import { idOf, type Suggestion } from './suggestion'
import { EditGroups, Impact } from './SuggestionPanel'
import {
  breakOf,
  insertSentence,
  linesOf,
  makeDocument,
  project,
  resolveSuggestions,
  suggestLine,
  type Line,
} from './model'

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
  const places = templateLines(template)
  // The server starts a bullet only behind a field that is in one.
  const bullets = new Set(
    [...places].flatMap(([id, each]) => (each.bullet === undefined ? [] : id)),
  )
  return { order, slots: new Map(slots.map((el) => [el.dataset.field!, el])), bullets, places }
}
function Field(props: PlateElementProps) {
  const styles = useContext(Styles)
  const field = String(props.element.field)
  const line = styles.get(field)
  return (
    <PlateElement
      {...props}
      attributes={{
        ...props.attributes,
        'data-field': field,
        'data-lead': line?.lead,
        'data-end': line?.end,
        'data-joined': line?.joined,
        'data-break': breakOf(props.element) && '',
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
      attributes={{ ...props.attributes, 'data-change': change?.id }}
      className={
        change?.type === 'remove' ? 'bg-score-low text-score-ink' : 'bg-score-high text-score-ink'
      }
    />
  )
}
/** Adds a bullet below the one with the cursor, as Enter does at its end. */
function AddBullet({
  bullets,
  places,
  disabled,
}: {
  bullets: Set<string>
  places: Places
  disabled: boolean
}) {
  const editor = useEditorRef()
  const at = useEditorSelector(
    ({ selection, children }) => {
      const index = selection?.focus.path[0] ?? -1
      return bullets.has(String(children[index]?.field).split('b')[0]) ? index : -1
    },
    [bullets],
  )
  return (
    <Hint text={m.lab__addBulletHint()}>
      <Button
        size="sm"
        variant="outline"
        disabled={disabled || at < 0}
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => {
          let last = at
          while (goesOn(places, editor.children[last + 1]?.field)) last++
          editor.tf.select(editor.api.end([last])!)
          editor.tf.insertBreak()
          editor.tf.focus()
        }}
      >
        <ListPlus />
        {m.lab__addBullet()}
      </Button>
    </Hint>
  )
}
export type { Suggestion }
export type PlateSnapshot = {
  value: Value
  fields: Record<string, string>
  pending: string[]
  discussions: Discussion[]
  decided: Decided
  /** Those of a letter, whose places are only right for the text they were made for. */
  changes?: Suggestion[]
}
export type Entry = NonNullable<
  NonNullable<(typeof AnnotationInput)['_output']['save']>['entries']
>[number]
type Props = {
  kind: 'resume' | 'letter'
  fields: Record<string, string>
  changes: Suggestion[]
  /** How many suggestions are left out, because their line was rewritten. */
  outdated?: number
  requirements: { id: string; text: string }[]
  html?: string
  initial?: Pick<PlateSnapshot, 'value' | 'discussions'>
  onSave: (snapshot: PlateSnapshot) => void
  /** What was said or decided, for the record. It comes before the save it belongs to. */
  onRecord?: (entries: Entry[]) => void
  onSelect?: (ids: string[]) => void
  locked?: boolean
  /** The PDF of the saved text, for the PDF view. */
  pdf?: ReactNode
  /** Whether the PDF view is open, for a page that keeps it while the document reloads. */
  print?: boolean
  onPrint?: (print: boolean) => void
  /** The rules behind each suggestion, by field. */
  shaped?: { baseline: boolean; fields: Record<string, string[]> }
  /** The name under which the table of approved lines finds this editor. */
  reuseKey?: string
  /** Brings the editor in view, before a line of that table is put in. */
  onReuse?: () => void
  /** Stands above the changes. `show` marks a line and its requirements. */
  summary?: (show: (field: string, requirementIds: string[]) => void) => ReactNode
}
export function PlateWorkspace({
  kind,
  fields: input,
  changes: proposals,
  outdated,
  html,
  requirements,
  initial,
  onSave,
  onRecord,
  onSelect,
  locked = false,
  pdf,
  print = false,
  onPrint,
  shaped,
  summary,
  reuseKey,
  onReuse,
}: Props) {
  const { order, slots, bullets, places } = useMemo(() => layout(html ?? ''), [html])
  const [value, setValue] = useState(
    () => initial?.value ?? makeDocument(input, proposals, order.length ? order : undefined),
  )
  const { pending, fields, blocked, authored } = useMemo(
    () => project(value, places),
    [value, places],
  )
  const [mode, setMode] = useState(pending.size ? 'suggestion' : 'editing')
  const [showComments, keepComments, toggleComments] = useViewOpen(`${kind}:comments`, true)
  const modes = [
    {
      ...{ value: 'editing', label: m.lab__editing(), note: m.lab__editingNote() },
      ...{ icon: Pen, variant: 'outline' as const },
    },
    {
      ...{ value: 'suggestion', label: m.lab__suggesting(), note: m.lab__suggestingNote() },
      ...{ icon: PencilLine, variant: 'success' as const },
    },
    {
      ...{ value: 'viewing', label: m.lab__viewing(), note: m.lab__viewingNote() },
      ...{ icon: Eye, variant: 'secondary' as const },
    },
  ]
  // The same object while no line changed, so that a key press draws only the field it is in.
  const drawn = JSON.stringify([...linesOf(value, places, mode !== 'viewing')])
  const styles = useMemo(
    () =>
      new Map(
        (JSON.parse(drawn) as [string, Line][]).flatMap(([field, line]) => {
          const base = field.split('b')[0]
          const el = slots.get(base)
          const place = places.get(base)
          return el && place ? [[field, lineStyle(el, { ...place, ...line })] as const] : []
        }),
      ),
    [drawn, slots, places],
  )
  const readOnly = locked || mode === 'viewing' || print
  const chosen = modes.find((opt) => opt.value === mode)!
  const [selected, select] = useState('')
  const [place, setPlace] = useState<string>()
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
    .filter((c) => pending.has(idOf(c)))
    .map((c) => ({
      ...c,
      id: idOf(c),
      // Nobody gives a reason for a paragraph of a letter. A new or a removed one says that it is.
      reason:
        c.at === undefined || (c.text && c.original)
          ? c.reason
          : c.text
            ? m.changes__added()
            : m.changes__removed(),
    }))
  for (const [id, { field, added, removed, reused, bullet }] of authored) {
    if (reused) {
      const { text, from: approvedFor, requirementIds } = reused
      const reason = m.lab__replacement({ removed: fields[field] })
      changes.push({ id, field, text, approvedFor, requirementIds, reason })
      continue
    }
    changes.push({
      id,
      field,
      text: added || removed,
      requirementIds: [],
      reason: bullet
        ? m.lab__newBullet()
        : added && removed
          ? m.lab__replacement({ removed })
          : added
            ? m.lab__inserted()
            : m.lab__removed(),
    })
  }
  const active = changes.find((c) => c.id === selected)
  const activeField = active?.field ?? place
  const refs = useRef<HTMLDivElement>(null)
  // Saves are debounced, so one save can carry several clicks.
  const clicks = useRef<Decided>({})
  const opened = useRef(new Set<string>())
  function save(next: Value, discussions = editor.getOption(discussionPlugin, 'discussions')) {
    if (locked) return
    const projection = project(next, places)
    onSave({
      value: next,
      discussions,
      fields: projection.fields,
      pending: [...projection.pending],
      decided: clicks.current,
      ...(kind === 'letter' && { changes: proposals }),
    })
  }
  function choose(id: string) {
    select(id)
    setPlace(undefined)
    if (id) opened.current.add(id)
    onSelect?.(changes.find((c) => c.id === id)?.requirementIds ?? [])
  }
  // A link from the Needs-you list names one change by its number in this list.
  const asked = focused(useSearch({ from: '/app' }).focus, 'change')
  const wanted = asked ? changes[Number(asked) - 1]?.id : undefined
  const landing = useLanding(asked, !!wanted, () => {
    if (!wanted) return
    // The link asks for the change, so its editor opens whatever the person likes to see.
    toggleComments(true)
    onPrint?.(false)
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
    // A letter is one long field, so what comes into view is the change itself.
    root
      ?.querySelector('[data-change="' + CSS.escape(selected) + '"]')
      ?.scrollIntoView({ block: 'center' })
    root?.querySelector('[data-linked]')?.scrollIntoView({ block: 'nearest' })
  }, [activeField, selected, mode, print])
  function decide(ids: string[], accept: boolean) {
    const threads = editor.getOption(discussionPlugin, 'discussions')
    clicks.current = {
      ...clicks.current,
      ...decided(ids, accept, proposals, opened.current, threads),
    }
    // Decisions on the assistant's résumé suggestions are recorded with the résumé's own save.
    onRecord?.(
      ids.flatMap((id) => {
        const own = authored.get(id)
        const given = kind === 'letter' && proposals.find((c) => idOf(c) === id)
        if (!own && !given) return []
        const answer = accept ? ('accept' as const) : ('reject' as const)
        const text = !own
          ? { before: (given && given.original) || '', after: (given && given.text) || '' }
          : own.reused
            ? { before: fields[own.field], after: own.reused.text }
            : { before: own.removed, after: own.added }
        return [{ id: crypto.randomUUID(), kind: answer, thread: id, ...text }]
      }),
    )
    editor
      .getApi(SuggestionPlugin)
      .suggestion.withoutSuggestions(() => resolveSuggestions(editor, ids, accept))
    choose('')
  }
  const viewing = locked || mode === 'viewing'
  useEffect(() => {
    if (!reuseKey) return
    const open = new Set(
      value.flatMap((block, index) =>
        typeof block.field === 'string' &&
        (breakOf(block) ||
          breakOf(value[index - 1]) ||
          block.children.some((leaf) => getInlineSuggestionData(leaf)))
          ? [block.field]
          : [],
      ),
    )
    setLineTarget(reuseKey, {
      texts: fields,
      open,
      locked: viewing,
      use(line, field) {
        flushSync(() => {
          onReuse?.()
          if (!field) return
          const index = editor.children.findIndex((block) => block.field === field)
          if (index < 0) return
          const id = crypto.randomUUID()
          const next = suggestLine(editor.children[index].children as TText[], line, id)
          editor
            .getApi(SuggestionPlugin)
            .suggestion.withoutSuggestions(() =>
              editor.tf.withNewBatch(() =>
                editor.tf.replaceNodes(next, { at: [index], children: true }),
              ),
            )
          toggleComments(true)
          setPlace(undefined)
          select(id)
        })
        if (field) return
        insertSentence(editor, line.text)
        editor.tf.focus()
      },
    })
    return () => setLineTarget(reuseKey)
  }, [reuseKey, onReuse, value, fields, viewing, editor, toggleComments])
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
            {/* The PDF has the whole panel. What stands around it stays mounted, with what was typed. */}
            <Card variant="panel" className={print ? 'hidden' : 'flex-row flex-wrap items-center'}>
              <HistoryButtons
                disabled={readOnly}
                revert={(redo) => (redo ? editor.tf.redo() : editor.tf.undo())}
              />
              {/* Plate @plate/mode-toolbar-button with shared shadcn menu controls. */}
              {!locked && (
                <DropdownMenu modal={false}>
                  <DropdownMenuTrigger asChild>
                    <Button size="sm" variant={chosen.variant}>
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
                        onPrint?.(false)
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
              {!locked && (
                <span role="status" className="text-xs text-muted-foreground">
                  {chosen.note}
                </span>
              )}
              {!!bullets.size && (
                <AddBullet bullets={bullets} places={places} disabled={readOnly} />
              )}
              <Button
                size="sm"
                variant="outline"
                aria-pressed={showComments}
                onClick={() => keepComments(!showComments)}
              >
                <MessageSquareText />
                {showComments ? m.lab__hide() : m.lab__show()}
              </Button>
              <CommentComposer show={() => toggleComments(true)} />
              {blocked && (
                <span
                  role="status"
                  className="ms-auto rounded-md bg-score-fair px-2 py-1 text-xs text-score-ink"
                >
                  {m.lab__blocked()}
                </span>
              )}
            </Card>
            {!!authored.size && (
              // Below the text, which would move while they type, and above the PDF.
              <p
                role="status"
                className={cn('px-3 text-xs text-muted-foreground', !print && 'order-last')}
              >
                {m.lab__notPrinted({ count: authored.size })}
              </p>
            )}
            <div
              ref={refs}
              className={
                showComments && !print
                  ? // Beside the text where both can be read, and otherwise below it.
                    'flex min-h-0 flex-1 flex-col gap-2 overflow-auto @3xl:grid @3xl:grid-cols-3'
                  : 'grid min-h-0 flex-1 grid-cols-1'
              }
            >
              <Card
                variant={print ? 'bleed' : 'panel'}
                className={
                  showComments && !print
                    ? 'min-h-48 min-w-0 flex-1 overflow-hidden @3xl:col-span-2 @3xl:min-h-0'
                    : 'min-h-0 min-w-0 overflow-hidden'
                }
              >
                {print ? (
                  pdf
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
                <Card
                  variant="panel"
                  className={
                    print
                      ? 'hidden'
                      : 'max-h-1/2 min-h-32 min-w-0 shrink-0 overflow-auto @3xl:max-h-none @3xl:min-h-0'
                  }
                >
                  {landing.done && (
                    <p role="status" className="text-sm text-muted-foreground">
                      {m.out__alreadyDone()}
                    </p>
                  )}
                  {summary?.((field, ids) => {
                    choose('')
                    setPlace(field)
                    onSelect?.(ids)
                  })}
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
                  {!!outdated && (
                    <p className="text-xs text-muted-foreground">
                      {m.changes__outdated({ count: outdated })}
                    </p>
                  )}
                  <EditGroups edits={changes} selected={selected}>
                    {(
                      {
                        id,
                        text,
                        original,
                        reason,
                        requirementIds,
                        placeholder,
                        example,
                        impact,
                        forPage,
                        approvedFor,
                        adaptedFrom,
                      },
                      i,
                    ) => (
                      <div className="relative" key={id}>
                        <div className="relative">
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
                            <Impact impact={impact} forPage={forPage} requirements={requirements} />
                            <span className="font-semibold">
                              {text ? asI18n(text) : original && asI18n(original)}
                            </span>
                            {!!reason && <span>{asI18n(reason)}</span>}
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
                          {/* On the edge of the button, where it takes no room, and not in it: the keyboard reaches it. */}
                          {(!!approvedFor || !!adaptedFrom) && (
                            <div className="absolute end-2 -bottom-2 flex">
                              <Reused
                                job={approvedFor ?? adaptedFrom?.from ?? ''}
                                adapted={!approvedFor}
                              />
                            </div>
                          )}
                        </div>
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
                    )}
                  </EditGroups>
                </Card>
              )}
            </div>
          </Plate>
        </DiscussionSave.Provider>
      </Styles.Provider>
    </div>
  )
}
