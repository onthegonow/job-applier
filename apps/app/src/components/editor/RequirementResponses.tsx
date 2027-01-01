import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { ColumnDef } from '@tanstack/react-table'
import { ChevronDown, X } from 'lucide-react'
import { Badge } from '@project/blocks/ui/badge'
import { Button } from '@project/blocks/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from '@project/blocks/ui/dropdown-menu'
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '@project/blocks/ui/tooltip'
import { ApprovedIn, useText } from './ApprovedIn'
import { DataTable } from '@/components/DataTable'
import { Hint } from '@/components/Hint'
import { asI18n, m } from '@/i18n/messages'
import { desktop } from '@/lib/desktop'
import { useLineTargets, type LineTarget } from '@/lib/line-targets'
import { usePaneScroll } from '@/lib/pane'
import { useViewChoice } from '@/lib/views'
import { problem } from '@/lib/preview'

type Document = 'resume' | 'letter' | 'message'
const read = (jobId: string, document: Document) =>
  desktop.post('/editor/requirement-lines', { jobId, document })
type Row = Awaited<ReturnType<typeof read>>['rows'][number]
type Removal = Pick<Row, 'text' | 'requirementId' | 'requirement'>
type Target = LineTarget & { region: 'us' | 'eu' }

const outcomes = {
  approved: { label: m.messages__approved, badge: 'secondary' },
  sent: { label: m.messages__sent, badge: 'outline' },
  accepted: { label: m.messages__accepted, badge: 'score-fair' },
  replied: { label: m.messages__replied, badge: 'score-high' },
} as const
const statuses = {
  covered: { label: m.job__covered, badge: 'score-high' },
  partial: { label: m.job__partial, badge: 'score-fair' },
  similar: { label: m.responses__similar, badge: 'outline' },
  none: { label: m.responses__noLine, badge: 'secondary' },
} as const

/** Says on hover and on focus why the assistant thinks that the two requirements are alike. */
function Similar({ judged: { relation, part, reason } }: { judged: NonNullable<Row['judged']> }) {
  return (
    <TooltipProvider>
      <Tooltip>
        <Badge asChild variant="outline">
          <TooltipTrigger>{m.responses__similar()}</TooltipTrigger>
        </Badge>
        <TooltipContent className="max-w-64">
          {relation === 'same'
            ? m.responses__same({ reason })
            : m.responses__overlaps({ part, reason })}
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  )
}

/** The template prints its own separators between the parts of a place, so some stand side by side. */
const placeName = (place: string) =>
  place
    .split('·')
    .map((part) => part.replace(/^[\s—–-]+|\s+$/gu, ''))
    .filter(Boolean)
    .join(' · ')

/** Where a line can go now, or why it can go nowhere. */
function placesFor(row: Row, document: Document, targets: Target[]) {
  if (row.names) return { why: m.responses__employer({ company: row.names }) }
  if (document === 'letter') {
    const there = targets.some(({ texts }) => texts.letter?.includes(row.text))
    return there ? { why: m.responses__there() } : { places: [] }
  }
  const all = targets.flatMap((target) =>
    (row.fields[target.region] ?? [])
      .filter((field) => field in target.texts)
      .map((field) => ({ target, field, text: target.texts[field] })),
  )
  if (all.some(({ text }) => text === row.text)) return { why: m.responses__there() }
  if (!all.length)
    return {
      why: row.place ? m.responses__place({ place: placeName(row.place) }) : m.responses__noPlace(),
    }
  const places = all.filter(({ target, field }) => !target.open.has(field))
  return places.length ? { places } : { why: m.responses__open() }
}

function UseLine({
  row,
  document,
  targets,
  disabled,
  onUsed,
}: {
  row: Row
  document: Document
  targets: Target[]
  disabled: boolean
  onUsed: () => void
}) {
  const used = useRef(false)
  const { places, why } = placesFor(row, document, targets)
  const line = {
    text: row.text,
    from: row.uses[0]?.job.name ?? '',
    requirementIds: row.number ? [row.requirementId] : [],
  }
  const label = m.responses__useLine({ line: row.text })
  const explained = label + '. ' + why
  if (disabled || !places)
    return disabled || !why ? (
      <Button size="sm" variant="outline" disabled aria-label={label}>
        {m.responses__use()}
      </Button>
    ) : (
      <Hint text={why}>
        {/* It still takes the focus, so the keyboard finds out why as well. */}
        <Button size="sm" variant="outline" aria-disabled aria-label={asI18n(explained)}>
          {m.responses__use()}
        </Button>
      </Hint>
    )
  if (places.length < 2) {
    const [one] = places
    return (
      <Button
        size="sm"
        variant="outline"
        aria-label={label}
        onClick={() => {
          const target = one?.target ?? targets[0]
          target.use(line, one?.field)
          onUsed()
        }}
      >
        {m.responses__use()}
      </Button>
    )
  }
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <Button size="sm" variant="outline" aria-label={label}>
          {m.responses__use()}
          <ChevronDown />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        className="max-w-md"
        onCloseAutoFocus={(event) => {
          if (!used.current) return
          // The way back to this button would hide the line that was just put in.
          used.current = false
          event.preventDefault()
          onUsed()
        }}
      >
        <DropdownMenuLabel>{m.responses__replace()}</DropdownMenuLabel>
        {places.map(({ target, field, text }) => (
          <DropdownMenuItem
            key={target.region + field}
            onSelect={() => {
              used.current = true
              target.use(line, field)
            }}
          >
            <span className="line-clamp-2">
              {targets.length > 1 && <strong>{target.region.toUpperCase()} </strong>}
              {asI18n(text)}
            </span>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/** Every requirement with the approved lines that show it: résumé lines or letter sentences. */
export function RequirementResponses({
  id,
  jobId,
  document,
  submitted,
  onClose,
  onUsed,
}: {
  id: string
  jobId: string
  document: Document
  submitted: boolean
  onClose: () => void
  /** Has to stay the same between renders. */
  onUsed: () => void
}) {
  const client = useQueryClient()
  const queryKey = ['requirement-lines', jobId, document]
  const lines = useQuery({
    ...{ queryKey, queryFn: () => read(jobId, document), retry: false },
    // It only looks whether the comparison has ended. Nothing starts from here.
    refetchInterval: ({ state }) => state.data?.comparison === 'pending' && 30_000,
  })
  // A message goes into no document, so it has nowhere to be used from here.
  const message = document === 'message'
  const targets = useLineTargets(jobId, message ? 'letter' : document)
  const scroll = usePaneScroll('requirement-lines:' + document + ':' + jobId)
  const [scope, choose] = useViewChoice(`${document}:lines-scope`, message ? 'all' : 'job', [
    'job',
    'all',
  ])
  const title = message ? m.messages__title() : m.responses__title()
  // The newest removal is the first to come back.
  const [removals, setRemovals] = useState<Removal[]>([])
  const undo = useRef<HTMLButtonElement>(null)
  const shown = useRef<HTMLButtonElement>(null)
  const change = useMutation({
    mutationFn: ({ line, removed }: { line: Removal; removed: boolean }) =>
      desktop.post('/editor/requirement-lines/remove', { ...line, removed }),
    onSuccess: async (_, { line, removed }) => {
      setRemovals((all) => (removed ? [...all, line] : all.slice(0, -1)))
      await client.invalidateQueries({ queryKey: ['requirement-lines'] })
    },
  })
  // The button that was pressed is gone afterwards, so the way back gets the focus.
  const done = change.isSuccess ? change.submittedAt : 0
  useEffect(() => {
    if (done) (undo.current ?? shown.current)?.focus()
  }, [done])
  const all = lines.data?.rows
  const rows = useMemo(
    () => (all ?? []).filter(({ number }) => scope === 'all' || number !== null),
    [all, scope],
  )
  const usable = useMemo(() => targets.filter((target) => !target.locked), [targets])
  const blocked = message
    ? null
    : submitted
      ? m.responses__submitted()
      : usable.length
        ? null
        : document === 'letter'
          ? m.responses__noLetter()
          : m.responses__noResume()
  const { mutate, isPending } = change
  const columns = useMemo<ColumnDef<Row>[]>(() => {
    const all: ColumnDef<Row>[] = [
      {
        id: 'requirement',
        accessorFn: (row) =>
          message
            ? row.requirement || m.messages__unsorted()
            : (row.number ? row.number + '. ' : '') + row.requirement,
        header: message ? m.messages__for() : m.responses__requirement(),
        size: message ? 200 : 300,
      },
      {
        id: 'line',
        accessorFn: (row) => row.text,
        header: message
          ? m.messages__message()
          : document === 'letter'
            ? m.responses__sentence()
            : m.responses__line(),
        size: 420,
        cell: ({ row: { original: row } }) => {
          const place = placeName(row.place)
          if (!row.text) return <p className="text-muted-foreground">{m.responses__none()}</p>
          return (
            <>
              <p className={message ? 'whitespace-pre-wrap' : undefined}>{asI18n(row.text)}</p>
              {place && <p className="text-xs text-muted-foreground">{asI18n(place)}</p>}
              {row.similar && (
                <p className="text-xs text-muted-foreground">
                  {m.responses__similarTo({ requirement: row.similar })}
                </p>
              )}
            </>
          )
        },
      },
      {
        id: 'status',
        accessorFn: (row) =>
          (row.message ? outcomes[row.message.outcome] : statuses[row.status]).label(),
        header: message ? m.messages__outcome() : m.responses__shows(),
        size: 120,
        cell: ({ row: { original: row } }) =>
          row.message ? (
            <Badge variant={outcomes[row.message.outcome].badge}>
              {outcomes[row.message.outcome].label()}
            </Badge>
          ) : row.judged ? (
            <Similar judged={row.judged} />
          ) : (
            <Badge variant={statuses[row.status].badge}>{statuses[row.status].label()}</Badge>
          ),
      },
      {
        id: 'job',
        accessorFn: (row) => row.uses.map(useText).join('\n'),
        header: m.responses__job(),
        size: 200,
        cell: ({ row: { original: row } }) => <ApprovedIn uses={row.uses} />,
      },
      {
        id: 'actions',
        header: m.responses__actions(),
        size: 120,
        cell: ({ row: { original: row } }) =>
          !!row.text && (
            <div className="flex items-start justify-between gap-1">
              <UseLine
                row={row}
                document={document}
                targets={usable}
                disabled={!!blocked}
                onUsed={onUsed}
              />
              <Button
                size="icon-sm"
                variant="ghost"
                title={m.responses__remove()}
                aria-label={m.responses__removeLine({
                  line: row.text,
                  requirement: row.requirement,
                })}
                disabled={isPending}
                onClick={() => {
                  const { text, requirementId, requirement } = row
                  mutate({ line: { text, requirementId, requirement }, removed: true })
                }}
              >
                <X />
              </Button>
            </div>
          ),
      },
    ]
    // A message is only read here: the next draft takes it by itself.
    return message ? all.filter(({ id }) => id !== 'actions') : all
  }, [document, message, usable, blocked, isPending, mutate, onUsed])
  const last = removals.at(-1)
  const controls = (
    <>
      <div
        role="group"
        aria-label={m.responses__scope()}
        className="flex items-center gap-0.5 rounded-lg bg-muted p-0.5"
      >
        {(['job', 'all'] as const).map((value) => (
          <Button
            key={value}
            ref={scope === value ? shown : undefined}
            size="sm"
            variant={scope === value ? 'outline' : 'ghost'}
            aria-pressed={scope === value}
            onClick={() => choose(value)}
          >
            {value === 'job' ? m.responses__thisJob() : m.responses__all()}
          </Button>
        ))}
      </div>
      {blocked && <p className="text-xs text-muted-foreground">{blocked}</p>}
      {!submitted && lines.data && lines.data.comparison !== 'done' && (
        <p className="text-xs text-muted-foreground">
          {lines.data.comparison === 'failed' ? m.responses__notCompared() : m.responses__pending()}
        </p>
      )}
      {last && (
        <div role="status" className="flex min-w-0 items-center gap-2 text-xs">
          <span className="max-w-xs truncate">{m.responses__removed({ line: last.text })}</span>
          <Button
            ref={undo}
            size="sm"
            variant="outline"
            disabled={isPending}
            onClick={() => mutate({ line: last, removed: false })}
          >
            {m.responses__undo()}
          </Button>
        </div>
      )}
      {change.isError && (
        <p role="alert" className="text-destructive">
          {problem(change.error, m.responses__failed())}
        </p>
      )}
      <Button
        size="icon-sm"
        variant="ghost"
        className="order-last"
        title={message ? m.messages__close() : m.responses__close()}
        aria-label={message ? m.messages__close() : m.responses__close()}
        onClick={onClose}
      >
        <X />
      </Button>
    </>
  )
  let body: ReactNode
  if (lines.isError)
    body = (
      <Button size="sm" variant="outline" onClick={() => void lines.refetch()}>
        {m.job__retry()}
      </Button>
    )
  else if (!all) body = m.job__loading()
  else
    body = (
      <DataTable
        unpaged
        adjustable
        scroller={scroll}
        controls={controls}
        empty={
          message
            ? scope === 'job'
              ? m.messages__none()
              : m.messages__empty()
            : scope === 'job'
              ? m.responses__noRequirements()
              : m.responses__empty()
        }
        fillColumn="line"
        mergeColumn="requirement"
        remember={`requirement-lines:${document}`}
        label={title}
        rows={rows}
        columns={columns}
        getRowId={(row) => JSON.stringify([row.requirementId, row.place, row.text])}
      />
    )
  return (
    <section
      id={id}
      aria-label={title}
      className="flex max-h-svh min-w-0 shrink-0 flex-col gap-2 rounded-lg border bg-background p-2 text-sm md:max-h-full"
    >
      {!all && <div className="flex flex-wrap items-center gap-2">{controls}</div>}
      {body}
    </section>
  )
}
