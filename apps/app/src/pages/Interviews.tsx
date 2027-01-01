import { useCallback, useId, useRef, useState } from 'react'
import type { I18nString } from '@pikku/react'
import { useMutation } from '@tanstack/react-query'
import { useNavigate, useSearch } from '@tanstack/react-router'
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@project/blocks/ui/alert-dialog'
import { Button } from '@project/blocks/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@project/blocks/ui/dialog'
import { Input } from '@project/blocks/ui/input'
import { Label } from '@project/blocks/ui/label'
import { NativeSelect, NativeSelectOption } from '@project/blocks/ui/native-select'
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@project/blocks/ui/sheet'
import { TablePage } from '@project/blocks/ui/table'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@project/blocks/ui/tabs'
import { Textarea } from '@project/blocks/ui/textarea'
import { CompanyLink } from '@/components/CompanySheet'
import { InterviewPrep } from '@/components/InterviewPrep'
import { InterviewReplies } from '@/components/InterviewReplies'
import { NextRound, ScoringStatus } from '@/components/InterviewScores'
import { InterviewTable } from '@/components/InterviewTable'
import { asI18n, m } from '@/i18n/messages'
import { SaveState } from '@/components/settings/SaveState'
import { byField, useAutosave, useTyped } from '@/lib/autosave'
import { desktop } from '@/lib/desktop'
import { useDraft } from '@/lib/draft'
import {
  clock,
  importFile,
  interviewsKey,
  readInterview,
  transcriptFiles,
  useForgetInterview,
  useInterview,
  useInterviews,
  useRefreshInterviews,
  type Interview,
  type InterviewDetail,
  type Quote,
} from '@/lib/interviews'
import { problem } from '@/lib/preview'
import { jobName, useTracker } from '@/lib/tracker'
import { useViewChoice } from '@/lib/views'

export function Interviews() {
  const { interviewId } = useSearch({ from: '/app/interviews' })
  const navigate = useNavigate()
  const { data, isError, refetch } = useInterviews()
  const { data: tracker } = useTracker()
  const [repeated, setRepeated] = useState(false)
  const add = useRef<HTMLButtonElement>(null)
  if (isError) return <Button onClick={() => void refetch()}>{m.job__retry()}</Button>
  if (!data) return m.job__loading()
  const { interviews } = data
  const current = interviews.find((each) => each.id === interviewId) ?? interviews.at(0)
  const open = (id?: string) => navigate({ to: '/app/interviews', search: { interviewId: id } })
  const name = ({ jobId, title, round }: Interview) => {
    const job = tracker?.jobs.find((each) => each.id === jobId)
    return [job ? jobName(job) : title, round].filter(Boolean).join(' · ')
  }
  return (
    <TablePage className="mx-auto max-w-screen-xl">
      <div className="flex flex-wrap items-center gap-2 print:hidden">
        <h1 className="me-auto text-2xl font-semibold tracking-tight">{m.nav__interviews()}</h1>
        {current && (
          <NativeSelect
            className="max-w-72"
            aria-label={m.interview__pick()}
            value={current.id}
            onChange={(event) => {
              setRepeated(false)
              void open(event.target.value)
            }}
          >
            {interviews.map((each) => {
              const label = name(each)
              return (
                <NativeSelectOption key={each.id} value={each.id}>
                  {asI18n(label)}
                </NativeSelectOption>
              )
            })}
          </NativeSelect>
        )}
        <AddTranscript
          button={add}
          onAdded={({ id, duplicate }) => {
            setRepeated(duplicate)
            void open(id)
          }}
        />
      </div>
      <InterviewPrep />
      {/* Printing gives the prep sheet alone. */}
      <div className="space-y-4 print:hidden">
        <InterviewReplies />
        {repeated && (
          <p role="status" className="text-sm">
            {m.interview__duplicate()}
          </p>
        )}
        {current ? (
          <Detail
            key={current.id}
            interview={current}
            onDeleted={() => {
              setRepeated(false)
              void open()
              // The dialog gives focus back to its own button, which is gone, so this comes after it.
              setTimeout(() => add.current?.focus())
            }}
          />
        ) : (
          <p className="py-6 text-sm">{m.interview__empty()}</p>
        )}
      </div>
    </TablePage>
  )
}

const views = {
  all: undefined,
  questions: 'question',
  requirements: 'requirement',
} as const
type View = keyof typeof views

function Detail({ interview, onDeleted }: { interview: Interview; onDeleted: () => void }) {
  const [liked, keep] = useViewChoice('interviews:show', 'all', [
    'all',
    'questions',
    'requirements',
  ])
  const { show = liked } = useSearch({ from: '/app/interviews' })
  const navigate = useNavigate()
  const { data, isError, refetch } = useInterview(interview.id)
  const [shown, setShown] = useState<{ quote?: Quote }>()
  const opener = useRef<HTMLElement | null>(null)
  const openQuote = useCallback((quote: Quote, from: HTMLElement) => {
    opener.current = from
    setShown({ quote })
  }, [])
  if (isError) return <Button onClick={() => void refetch()}>{m.job__retry()}</Button>
  if (!data) return m.job__loading()
  const { items, state } = data
  const count = (type: 'question' | 'requirement') =>
    items.filter((item) => item.type === type).length
  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        {interview.jobId && (
          <p className="me-2 text-sm font-medium">
            <CompanyLink jobId={interview.jobId} />
          </p>
        )}
        <Button
          size="sm"
          variant="outline"
          aria-haspopup="dialog"
          onClick={(event) => {
            opener.current = event.currentTarget
            setShown({})
          }}
        >
          {m.interview__showTranscript()}
        </Button>
        <EditInterview interview={data} />
        <DeleteInterview id={interview.id} onDeleted={onDeleted} />
      </div>
      {state === 'reading' ? (
        <p role="status" className="text-sm">
          {m.interview__reading()}
        </p>
      ) : state === 'failed' ? (
        <div className="flex flex-wrap items-center gap-3">
          <p role="alert" className="text-sm text-destructive">
            {m.interview__failed()}
          </p>
          <ReadAgain id={interview.id} label={m.interview__retry()} />
        </div>
      ) : state === 'none' ? (
        <div className="flex flex-wrap items-center gap-3">
          <p className="text-sm">{m.interview__notRead()}</p>
          <ReadAgain id={interview.id} label={m.interview__read()} />
        </div>
      ) : state === 'too_long' ? (
        <p className="text-sm">{m.interview__tooLong()}</p>
      ) : (
        !items.length && <p className="text-sm">{m.interview__nothingFound()}</p>
      )}
      {data.leftOut > 0 && (
        <p className="text-sm text-muted-foreground">
          {data.leftOut === 1
            ? m.interview__leftOutOne()
            : m.interview__leftOut({ count: data.leftOut })}
        </p>
      )}
      {state === 'done' && <ScoringStatus interview={data} />}
      <NextRound interview={data} />
      {items.length > 0 && (
        <Tabs
          value={show}
          onValueChange={(next) => {
            keep(next as View)
            void navigate({
              to: '/app/interviews',
              search: {
                interviewId: interview.id,
                show: next === 'questions' || next === 'requirements' ? next : undefined,
              },
              replace: true,
            })
          }}
        >
          <TabsList aria-label={m.interview__filter()}>
            <TabsTrigger value="all">{m.interview__all({ count: items.length })}</TabsTrigger>
            <TabsTrigger value="questions">
              {m.interview__questions({ count: count('question') })}
            </TabsTrigger>
            <TabsTrigger value="requirements">
              {m.interview__requirements({ count: count('requirement') })}
            </TabsTrigger>
          </TabsList>
          {(Object.keys(views) as View[]).map((view) => (
            <TabsContent key={view} value={view}>
              <InterviewTable interview={data} type={views[view]} open={openQuote} />
            </TabsContent>
          ))}
        </Tabs>
      )}
      <Sheet open={!!shown} onOpenChange={(value) => !value && setShown(undefined)}>
        {shown && (
          <TranscriptPane
            segments={data.segments}
            quote={shown.quote}
            restore={() => opener.current?.focus({ preventScroll: true })}
          />
        )}
      </Sheet>
    </>
  )
}

function ReadAgain({ id, label }: { id: string; label: I18nString }) {
  const refresh = useRefreshInterviews()
  const read = useMutation({
    mutationFn: () => desktop.post('/interviews/read-transcript', { interviewId: id }),
    onSuccess: refresh,
  })
  return (
    <>
      <Button size="sm" variant="outline" disabled={read.isPending} onClick={() => read.mutate()}>
        {label}
      </Button>
      {read.isError && (
        <p role="alert" className="text-sm text-destructive">
          {problem(read.error, m.interview__readFailed())}
        </p>
      )}
    </>
  )
}

const center = (element: HTMLElement | null) => element?.scrollIntoView({ block: 'center' })

function TranscriptPane({
  segments,
  quote,
  restore,
}: {
  segments: InterviewDetail['segments']
  quote?: Quote
  restore: () => void
}) {
  return (
    <SheetContent
      closeLabel={m.interview__close()}
      onCloseAutoFocus={(event) => {
        event.preventDefault()
        restore()
      }}
    >
      <SheetHeader>
        <SheetTitle>{m.interview__transcript()}</SheetTitle>
        <SheetDescription className={quote ? undefined : 'sr-only'}>
          {quote ? m.interview__transcriptNote() : m.interview__transcript()}
        </SheetDescription>
      </SheetHeader>
      <ol className="min-h-0 space-y-4 overflow-y-auto px-4 pb-6 text-sm leading-6">
        {segments.map(({ id, speaker, at, text }) => {
          const start = quote?.segmentId === id ? text.indexOf(quote.text) : -1
          const time = at === null ? '' : clock(at)
          const before = text.slice(0, start)
          const after = text.slice(start + (quote?.text.length ?? 0))
          return (
            <li key={id}>
              <p className="text-xs font-semibold text-muted-foreground">
                {speaker ? asI18n(speaker) : m.interview__unknownSpeaker()}
                {time && <span className="ms-2 tabular-nums">{asI18n(time)}</span>}
              </p>
              <p className="wrap-anywhere">
                {quote && start >= 0 ? (
                  <>
                    {asI18n(before)}
                    <mark ref={center} className="bg-priority text-score-ink">
                      {asI18n(quote.text)}
                    </mark>
                    {asI18n(after)}
                  </>
                ) : (
                  asI18n(text)
                )}
              </p>
            </li>
          )
        })}
      </ol>
    </SheetContent>
  )
}

type Place = { jobId: string; round: string }
function PlaceFields({
  place,
  change,
  leave,
}: {
  place: Place
  change: (place: Partial<Place>) => void
  /** The round was left. */
  leave?: () => void
}) {
  const id = useId()
  const { data } = useTracker()
  const jobs = data?.jobs.filter((job) => !job.hiddenFromTracker || job.id === place.jobId) ?? []
  return (
    <>
      <div className="grid gap-1.5">
        <Label htmlFor={id + 'role'}>{m.interview__role()}</Label>
        <NativeSelect
          id={id + 'role'}
          aria-describedby={id + 'note'}
          value={place.jobId}
          onChange={(event) => change({ jobId: event.target.value })}
        >
          <NativeSelectOption value="">{m.interview__noRole()}</NativeSelectOption>
          {jobs.map((job) => {
            const label = jobName(job)
            return (
              <NativeSelectOption key={job.id} value={job.id}>
                {asI18n(label)}
              </NativeSelectOption>
            )
          })}
        </NativeSelect>
        <p id={id + 'note'} className="text-xs text-muted-foreground">
          {m.interview__roleNote()}
        </p>
      </div>
      <div className="grid gap-1.5">
        <Label htmlFor={id + 'round'}>{m.interview__round()}</Label>
        <Input
          id={id + 'round'}
          maxLength={80}
          placeholder={m.interview__roundHint()}
          value={place.round}
          onChange={(event) => change({ round: event.target.value })}
          onBlur={leave}
        />
      </div>
    </>
  )
}
const attach = (interviewId: string, { jobId, round }: Place) =>
  desktop.post('/interviews/attach', { interviewId, jobId: jobId || null, round })

function AddTranscript({
  button,
  onAdded,
}: {
  button: React.Ref<HTMLButtonElement>
  onAdded: (result: { id: string; duplicate: boolean }) => void
}) {
  const [open, setOpen] = useState(false)
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button ref={button}>{m.interview__add()}</Button>
      </DialogTrigger>
      <DialogContent closeLabel={m.interview__close()}>
        <AddForm
          onAdded={(result) => {
            setOpen(false)
            onAdded(result)
          }}
        />
      </DialogContent>
    </Dialog>
  )
}

function AddForm({ onAdded }: { onAdded: (result: { id: string; duplicate: boolean }) => void }) {
  const id = useId()
  const refresh = useRefreshInterviews()
  const [file, setFile] = useState<File>()
  // What was typed outlasts a reload and a closed dialog. A picked file cannot.
  const { draft, edit, saved } = useDraft<Place & { text: string }>('transcript')
  const { text = '', jobId = '', round = '' } = draft ?? {}
  const place = { jobId, round }
  const add = useMutation({
    mutationFn: () =>
      file ? importFile(file) : desktop.post('/interviews/import-text', { title: '', text }),
  })
  // Importing the same words again finds the same interview, so a second try after a failed
  // save of the role does not add it twice.
  const save = useMutation({
    mutationFn: async () => {
      const result = await add.mutateAsync()
      // A repeat keeps the role it already has unless another one was chosen here.
      if (place.jobId || (place.round && !result.duplicate)) await attach(result.id, place)
      return result
    },
    onSuccess: async (result) => {
      saved({ text, jobId, round })
      await refresh()
      onAdded(result)
    },
  })
  return (
    <form
      className="grid gap-4"
      onSubmit={(event) => {
        event.preventDefault()
        save.mutate()
      }}
    >
      <DialogHeader>
        <DialogTitle>{m.interview__add()}</DialogTitle>
        <DialogDescription>{m.interview__addNote()}</DialogDescription>
      </DialogHeader>
      <div className="grid gap-1.5">
        <Label htmlFor={id + 'file'}>{m.interview__file()}</Label>
        <Input
          id={id + 'file'}
          type="file"
          accept={transcriptFiles}
          onChange={(event) => setFile(event.target.files?.[0])}
        />
      </div>
      <div className="grid gap-1.5">
        <Label htmlFor={id + 'text'}>{m.interview__paste()}</Label>
        <Textarea
          id={id + 'text'}
          className="max-h-48"
          rows={5}
          maxLength={2_000_000}
          disabled={!!file}
          value={text}
          onChange={(event) => edit({ text: event.target.value })}
        />
      </div>
      <PlaceFields place={place} change={edit} />
      {save.isError && (
        <p role="alert" className="text-sm text-destructive">
          {problem(save.error, add.isError ? m.interview__addFailed() : m.interview__saveFailed())}
        </p>
      )}
      <DialogFooter>
        <Button type="submit" disabled={save.isPending || !(file || text.trim())}>
          {m.interview__add()}
        </Button>
      </DialogFooter>
    </form>
  )
}

function EditInterview({ interview }: { interview: InterviewDetail }) {
  const [open, setOpen] = useState(false)
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button size="sm" variant="outline">
          {m.interview__edit()}
        </Button>
      </DialogTrigger>
      <DialogContent closeLabel={m.interview__close()} aria-describedby={undefined}>
        <EditForm interview={interview} />
      </DialogContent>
    </Dialog>
  )
}

function EditForm({ interview }: { interview: InterviewDetail }) {
  const refresh = useRefreshInterviews()
  const { id } = interview
  const { now, change, ...saving } = useAutosave<Place, InterviewDetail>({
    name: 'interview:' + id,
    queryKey: [...interviewsKey, id],
    view: interview,
    read: () => readInterview(id),
    saved: ({ jobId, round }) => ({ jobId: jobId ?? '', round }),
    merge: byField,
    send: async (place, view) => {
      await attach(id, place)
      return { ...view, jobId: place.jobId || null, round: place.round }
    },
    onSaved: () => void refresh(),
  })
  const typed = useTyped<'round'>('interview-round:' + id, (_field, round) => {
    change((place) => ({ ...place, round: round.trim() }))
  })
  if (!now) return null
  return (
    <div className="grid gap-4">
      <DialogHeader>
        <DialogTitle>{m.interview__editTitle()}</DialogTitle>
      </DialogHeader>
      <PlaceFields
        place={{ ...now, round: typed.text('round', now.round) }}
        change={({ jobId, round }) => {
          if (round !== undefined) typed.type('round', round)
          // The arrow keys can pass by other jobs, and a job that is attached may change its status.
          else if (jobId !== undefined) change((place) => ({ ...place, jobId }), { quick: true })
        }}
        leave={() => typed.leave('round')}
      />
      <SaveState {...saving} saved={!!interview.jobId || !!interview.round} />
    </div>
  )
}

function DeleteInterview({ id, onDeleted }: { id: string; onDeleted: () => void }) {
  const forget = useForgetInterview()
  const remove = useMutation({
    mutationFn: () => desktop.post('/interviews/delete', { interviewId: id }),
    onSuccess: () => {
      forget(id)
      onDeleted()
    },
  })
  return (
    <AlertDialog>
      <AlertDialogTrigger asChild>
        <Button size="sm" variant="outline">
          {m.interview__delete()}
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{m.interview__deleteTitle()}</AlertDialogTitle>
          <AlertDialogDescription>{m.interview__deleteNote()}</AlertDialogDescription>
        </AlertDialogHeader>
        {remove.isError && (
          <p role="alert" className="text-sm text-destructive">
            {problem(remove.error, m.interview__deleteFailed())}
          </p>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel>{m.interview__cancel()}</AlertDialogCancel>
          <Button variant="destructive" disabled={remove.isPending} onClick={() => remove.mutate()}>
            {m.interview__delete()}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
