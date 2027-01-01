import { problem, whatFailed } from '@/lib/preview'
import type { I18nString } from '@pikku/react'
import { SaveState } from '@/components/settings/SaveState'
import { alike, byField, refusal as refuse, unlike, useAutosave, useTyped } from '@/lib/autosave'
import { Disclosure } from '@/components/Disclosure'
import { Link, useSearch } from '@tanstack/react-router'
import { useNavItems } from '@/components/layout/nav'
import { documentStep } from '@/lib/form-document'
import { readPane, writePane, usePaneScroll } from '@/lib/pane'
import { focused, useLanding } from '@/lib/landing'
import { JobIdLink } from '@/components/ListingLink'
import { CompanyIn, CompanyLink } from '@/components/CompanySheet'
import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
} from 'react'
import type { ColumnDef } from '@tanstack/react-table'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Check, ExternalLink, History, ShieldAlert } from 'lucide-react'
import { Button } from '@project/blocks/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@project/blocks/ui/card'
import { Label } from '@project/blocks/ui/label'
import { NativeSelect, NativeSelectOption } from '@project/blocks/ui/native-select'
import { Textarea } from '@project/blocks/ui/textarea'
import { desktop } from '@/lib/desktop'
import { isSubmitted, useJob, useChange, type Job } from '@/lib/tracker'
import { AssistantNotice } from '@/components/AssistantNotice'
import { useAutomationRefusal } from '@/lib/provider'
import { SheetReview } from '@/components/editor/SheetReview'
import { FieldStatus, useCodexStatus } from '@/components/editor/CodexStatus'
import { Checkbox } from '@project/blocks/ui/checkbox'
import { Input } from '@project/blocks/ui/input'
import { DataTable } from '@/components/DataTable'
import { asI18n, m } from '@/i18n/messages'

const questionsKey = ['submission-questions']
const readQuestions = () => desktop.get('/forms/questions', {})
const readForms = (jobId: string) => desktop.get('/forms/jobs/:jobId', { jobId })
const readForm = (jobId: string, formId: string) =>
  desktop.get('/forms/jobs/:jobId/:formId', { jobId, formId })
const readHistory = (jobId: string, formId: string, questionId: string) =>
  desktop.get('/forms/jobs/:jobId/:formId/history', { jobId, formId, questionId })

type QuestionRow = Awaited<ReturnType<typeof readQuestions>>['records'][number]
type Questions = Awaited<ReturnType<typeof readQuestions>>
type Form = Awaited<ReturnType<typeof readForm>>
type Field = Form['fields'][number]
type Answers = Awaited<ReturnType<typeof readHistory>>
type Revision = Answers['answers'][number]
type Answer = NonNullable<Revision['answer']>
type Scope = Revision['scope']

function answerText(answer: Answer) {
  const text = Array.isArray(answer) ? answer.join('\n') : answer
  return asI18n(text)
}

function scopeLabel(scope: Scope) {
  return scope === 'global' ? m.forms__scopeGlobal() : m.forms__scopeJob()
}

function revisionLabel(state: Revision['state']) {
  switch (state) {
    case 'approved':
      return m.forms__approved()
    case 'revoked':
      return m.forms__revoked()
    case 'draft':
      return m.forms__draft()
  }
}

function capturedDate(date: string) {
  return new Date(date).toLocaleString()
}

export function Forms() {
  const { job } = useJob()
  return (
    <div className="mx-auto max-w-5xl space-y-4 py-5">
      {job && <EmployerPages job={job} key={job.id + ':' + job.pages} />}
      <Disclosure panel view="forms:library" label={m.flow__library()}>
        <QuestionCatalog />
      </Disclosure>
    </div>
  )
}

function questionRowId(row: QuestionRow) {
  return row.jobId + ':' + row.fieldId
}

function QuestionCatalog() {
  const { jobs } = useJob()
  const locked = useMemo(() => new Set(jobs.filter(isSubmitted).map((j) => j.id)), [jobs])
  const { data, isPending, isError, isFetching, refetch } = useQuery({
    queryKey: questionsKey,
    queryFn: readQuestions,
    retry: false,
  })
  const [picked, setPicked] = useState('')
  const detail = useRef<HTMLDivElement>(null)
  const selected = data?.records.find(
    (row) => !locked.has(row.jobId) && questionRowId(row) === picked,
  )
  const hasSelection = Boolean(selected)
  useEffect(() => {
    if (hasSelection) detail.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
  }, [picked, hasSelection])

  const columns = useMemo<ColumnDef<QuestionRow>[]>(
    () => [
      {
        id: 'title',
        accessorFn: (row) => row.title,
        header: m.forms__tableJob(),
        cell: ({ row: { original: row } }) => (
          <Button asChild size="cell" variant="link">
            <a href={'/app/forms?jobId=' + encodeURIComponent(row.jobId)}>{asI18n(row.title)}</a>
          </Button>
        ),
      },
      {
        id: 'company',
        accessorFn: (row) => row.company,
        header: m.forms__tableCompany(),
        cell: ({ row }) => <CompanyLink jobId={row.original.jobId} />,
      },
      {
        id: 'jobId',
        accessorFn: (row) => row.jobId,
        header: m.run__jobId(),
        cell: ({ row }) => <JobIdLink id={row.original.jobId} />,
      },
      {
        id: 'question',
        accessorFn: (row) => row.question,
        header: m.forms__question(),
        cell: ({ row }) =>
          locked.has(row.original.jobId) ? (
            asI18n(row.original.observedQuestion)
          ) : (
            <CatalogQuestion row={row.original} />
          ),
      },
      {
        id: 'answer',
        accessorFn: (row) => (row.answer?.answer ? answerText(row.answer.answer) : ''),
        header: m.forms__answer(),
        cell: ({ row: { original: row } }) => (
          <div className="min-w-36 max-w-md space-y-1">
            {row.answer?.answer && (
              <p className="line-clamp-3 whitespace-pre-wrap">{answerText(row.answer.answer)}</p>
            )}
            {row.classification === 'blocked' || row.classification === 'sensitive' ? (
              <p className="text-xs text-muted-foreground">{m.forms__privateShort()}</p>
            ) : (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={locked.has(row.jobId)}
                onClick={() => setPicked(questionRowId(row))}
              >
                {m.forms__editAnswer()}
              </Button>
            )}
          </div>
        ),
      },
      {
        id: 'state',
        accessorFn: (row) => (row.answer ? revisionLabel(row.answer.state) : m.forms__noAnswer()),
        header: m.forms__answerState(),
      },
    ],
    [locked],
  )

  return (
    <Card>
      <CardHeader>
        <CardTitle>{m.forms__catalog()}</CardTitle>
        <CardDescription>{m.forms__catalogHelp()}</CardDescription>
      </CardHeader>
      <CardContent layout="stack">
        {isPending && <p role="status">{m.job__loading()}</p>}
        {isError && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={isFetching}
            onClick={() => {
              void refetch()
            }}
          >
            {m.forms__catalogRetry()}
          </Button>
        )}
        {data && (
          <DataTable
            rows={data.records}
            columns={columns}
            remember="library"
            label={m.forms__catalog()}
            initialSorting={[{ id: 'title', desc: false }]}
            getRowId={questionRowId}
          />
        )}
        {selected && (
          <div className="space-y-2 rounded-md border p-3" ref={detail}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="min-w-0 text-sm font-medium">{asI18n(selected.question)}</h2>
              <Button type="button" variant="ghost" size="sm" onClick={() => setPicked('')}>
                {m.job__close()}
              </Button>
            </div>
            <QuestionReview
              key={questionRowId(selected) + selected.questionVersion}
              formId={selected.formId}
              jobId={selected.jobId}
              field={{
                acceptsLetter: false,
                privacy: false,
                fieldId: selected.fieldId,
                questionId: selected.questionId,
                questionVersion: selected.questionVersion,
                label: selected.question,
                kind: selected.kind,
                classification: selected.classification,
                required: selected.required,
                context: selected.context,
                options: selected.options,
              }}
            />
          </div>
        )}
      </CardContent>
    </Card>
  )
}

function CatalogQuestion({ row }: { row: QuestionRow }) {
  const [editing, setEditing] = useState(false)
  const client = useQueryClient()
  const { questionId } = row
  const { now, change, ...saving } = useAutosave<{ text: string }, Questions>({
    name: 'question:' + questionId,
    queryKey: questionsKey,
    view: client.getQueryData<Questions>(questionsKey),
    read: readQuestions,
    saved: ({ records }) => ({
      text: (records.find((each) => each.questionId === questionId) ?? row).question,
    }),
    merge: byField,
    send: async ({ text }, { records }) => {
      const { question, questionVersion } = await desktop.post('/forms/questions', {
        questionId,
        expectedQuestionVersion: (records.find((each) => each.questionId === questionId) ?? row)
          .questionVersion,
        text,
      })
      return {
        records: records.map((each) =>
          each.questionId === questionId ? { ...each, question, questionVersion } : each,
        ),
      }
    },
    onSaved: () => {
      for (const key of [
        'submission-questions',
        'submission-form',
        'submission-answer-history',
        'submission',
        'approved-form-evidence',
      ])
        void client.invalidateQueries({ queryKey: [key] })
    },
  })
  // New wording ends the approval of its answers, so half of it is never saved.
  const typed = useTyped<'text'>(
    'question-text:' + questionId,
    (_field, text) => {
      if (!text.trim()) return m.targets__needsText()
      change(() => ({ text: text.trim() }))
    },
    { whole: true },
  )
  const field = useId()
  const canEdit = row.classification !== 'sensitive' && row.classification !== 'blocked'

  return (
    <div className="min-w-48 max-w-lg space-y-1">
      {editing ? (
        <div className="space-y-2">
          <Textarea
            aria-label={m.forms__editQuestion()}
            aria-invalid={!!typed.problems.text}
            aria-describedby={field}
            value={typed.text('text', now?.text ?? row.question)}
            maxLength={800}
            onChange={(event) => typed.type('text', event.currentTarget.value)}
            onBlur={() => typed.leave('text')}
          />
          <p
            id={field}
            role={typed.problems.text && 'alert'}
            className={
              'text-xs ' + (typed.problems.text ? 'text-destructive' : 'text-muted-foreground')
            }
          >
            {typed.problems.text ?? m.forms__questionNote()}
          </p>
          <SaveState {...saving} saved />
          <Button type="button" size="sm" variant="outline" onClick={() => setEditing(false)}>
            {m.job__close()}
          </Button>
        </div>
      ) : (
        <>
          <p className="whitespace-pre-wrap">{asI18n(row.question)}</p>
          {row.observedQuestion !== row.question && (
            <p className="text-xs text-muted-foreground">
              {m.forms__originalQuestion({ text: row.observedQuestion })}
            </p>
          )}
          {canEdit && (
            <Button type="button" size="sm" variant="ghost" onClick={() => setEditing(true)}>
              {m.forms__editQuestion()}
            </Button>
          )}
        </>
      )}
    </div>
  )
}

function EmployerPages({ job }: { job: Job }) {
  const client = useQueryClient()
  const refusal = useAutomationRefusal()
  const change = useChange()
  const pages = useQuery({
    queryKey: ['submission-forms', job.id, job.pages],
    queryFn: () => readForms(job.id),
    retry: false,
  })
  const pending = job.requests.find((r) => r.kind === 'capture')
  const lastCapture = useRef(pending?.token)
  useEffect(() => {
    if (lastCapture.current && !pending) {
      void client.invalidateQueries({ queryKey: ['submission-forms', job.id] })
      void client.invalidateQueries({ queryKey: ['submission-questions'] })
      void client.invalidateQueries({ queryKey: ['submission-form'] })
      void client.invalidateQueries({ queryKey: ['answer-fill', job.id] })
    }
    lastCapture.current = pending?.token
  }, [pending, client, job.id])
  const list = [...(pages.data?.forms ?? [])].reverse()
  const selectionKey = 'submission-page:' + job.id + ':' + job.pages
  const [picked, setPicked] = useState(() => readPane(selectionKey) ?? '')
  function pick(formId: string) {
    writePane(selectionKey, formId)
    setPicked(formId)
  }
  const current = list.find((page) => page.formId === picked) ?? list.at(-1)
  // A link from the Needs-you list names one question. Open its page and land on it.
  const fieldId = focused(useSearch({ from: '/app/forms' }).focus, 'field')
  const asked = useQuery({
    queryKey: ['submission', job.id],
    queryFn: () => desktop.get('/forms/questions', { jobId: job.id }),
    enabled: !!fieldId,
    retry: false,
  })
  const wanted = asked.data?.records.find((row) => row.fieldId === fieldId)
  const landing = useLanding(
    fieldId,
    asked.data &&
      pages.data &&
      !!wanted &&
      wanted.answer?.state !== 'approved' &&
      !isSubmitted(job),
    () => wanted && pick(wanted.formId),
  )
  function refresh() {
    void client.invalidateQueries({ queryKey: ['submission'] })
    void client.invalidateQueries({ queryKey: ['submission-form'] })
    void client.invalidateQueries({ queryKey: ['submission-questions'] })
    void client.invalidateQueries({ queryKey: ['tracker'] })
    void pages.refetch()
  }
  const url = current?.formUrl || job.application
  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <div className="me-auto">
          <h1 className="text-xl font-semibold">{m.flow__formName()}</h1>
          {/* A narrow header has no room for it. */}
          <div className="sm:hidden">
            <CompanyLink jobId={job.id} />
          </div>
        </div>
        {url && (
          <Button size="sm" variant="outline" asChild>
            <a href={url} target="_blank" rel="noreferrer">
              {m.flow__openForm()}
              <ExternalLink />
            </a>
          </Button>
        )}
        <Button size="sm" variant="outline" onClick={refresh} disabled={pages.isFetching}>
          {m.flow__refresh()}
        </Button>
        <Button
          size="sm"
          disabled={!!pending || change.isPending || !!refusal}
          onClick={() => change.mutate({ jobId: job.id, version: job.version, request: 'capture' })}
        >
          {current ? m.flow__next() : m.flow__capture()}
        </Button>
      </div>
      <AssistantNotice feature="forms" />
      {landing.done && (
        <p role="status" className="text-sm text-muted-foreground">
          {m.out__alreadyDone()}
        </p>
      )}
      {!pending && !current && !pages.isPending && !refusal ? (
        <p className="rounded-lg border bg-background p-5 text-sm">{m.flow__captureHint()}</p>
      ) : null}
      {change.isError || pages.isError ? (
        <p role="alert">{problem(change.error, m.flow__error())}</p>
      ) : null}
      <div className="flex flex-wrap items-center gap-3 text-sm" role="status">
        {job.cover === 'allowed' && (
          <span className="font-medium text-primary">{m.flow__detected()}</span>
        )}
      </div>
      {list.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          {list.map((page, index) => (
            <Button
              size="sm"
              key={page.formId}
              variant={page.formId === current?.formId ? 'default' : 'outline'}
              onClick={() => pick(page.formId)}
            >
              {m.flow__pageFields({ num: index + 1, total: page.fieldCount })}
            </Button>
          ))}
          <span className="ms-auto text-xs text-muted-foreground">{m.flow__private()}</span>
        </div>
      )}
      {current && (
        <>
          <ApplicationPage
            key={current.formId}
            job={job}
            formId={current.formId}
            land={
              landing.ref && wanted?.formId === current.formId
                ? { fieldId: wanted.fieldId, ref: landing.ref }
                : undefined
            }
          />
          <Disclosure panel view="forms:advanced" label={m.flow__advanced()}>
            <FormReview key={current.formId} jobId={job.id} formId={current.formId} />
          </Disclosure>
        </>
      )}
    </>
  )
}
function manual(field: Field) {
  return (
    ['blocked', 'sensitive'].includes(field.classification) ||
    field.kind === 'file' ||
    (!field.privacy &&
      /\b(consent|privacy policy|acknowledge|certify|agree to|terms of)\b/i.test(field.label))
  )
}
type Values = Record<string, Answer>
const listed = (answer: Answer) => (Array.isArray(answer) ? answer : answer ? [answer] : [])
/** As the server keeps it. */
const trimmed = (answer: Answer) => (Array.isArray(answer) ? answer : answer.trim())
function nonempty(answer: Answer | undefined) {
  return Array.isArray(answer) ? answer.length > 0 : !!answer?.trim()
}
function ApplicationPage({
  job,
  formId,
  land,
}: {
  job: Job
  formId: string
  /** The question a Needs-you link asks for, and what brings it into view. */
  land?: { fieldId: string; ref: (item: HTMLElement | null) => void }
}) {
  const refusal = useAutomationRefusal()
  const client = useQueryClient()
  const request = useChange()
  const page = useQuery({
    queryKey: ['submission-form', job.id, formId],
    queryFn: () => readForm(job.id, formId),
    retry: false,
  })
  const key = ['submission', job.id, formId]
  const readAnswers = () => desktop.get('/forms/questions', { jobId: job.id })
  const answers = useQuery({ queryKey: key, queryFn: readAnswers, retry: false })
  const steps = useNavItems()
  const trackScroll = usePaneScroll('submission:' + job.id + ':' + formId)
  const attachScroll = useCallback(
    (node: HTMLDivElement | null) => trackScroll(node?.closest('main') ?? null),
    [trackScroll],
  )
  const queued = job.requests.find((r) => r.kind === 'fill' && r.formId === formId)
  const receipt = job.verifiedPages?.find((p) => p.formId === formId)
  const fillStatus = useCodexStatus(job.id, queued?.token, false)
  const entriesOf = ({ records }: Questions) => records.filter((r) => r.formId === formId)
  const entries = answers.data ? entriesOf(answers.data) : []
  const fields = page.data?.fields ?? []
  const latestIn = (view: Questions, f: Field) => {
    const a = entriesOf(view).find((r) => r.fieldId === f.fieldId)?.answer
    return a?.scope === 'job' ? a : undefined
  }
  const latest = (f: Field) => answers.data && latestIn(answers.data, f)
  const manualField = (f: Field) =>
    manual(f) ||
    fields.filter((x) => x.questionId === f.questionId).length > 1 ||
    (!f.privacy &&
      /\b(privacy policy|consent|certify|acknowledge|agree to|terms of)\b/i.test(
        entries.find((r) => r.fieldId === f.fieldId)?.observedQuestion ?? '',
      ))
  const usable = fields.filter((f) => !manualField(f))
  /** What each field shows without the person's edits: its saved answer, or else the suggestion. */
  const savedIn = (view: Questions): Values =>
    Object.fromEntries(
      usable.map((f) => {
        const last = latestIn(view, f)
        return [f.questionId, (last ? last.answer : f.suggestion?.answer) ?? '']
      }),
    )
  const post = (
    view: Questions,
    f: Field,
    rest: { action: 'save' | 'approve' | 'revoke'; answer?: Answer },
  ) =>
    desktop.post('/forms/answers', {
      jobId: job.id,
      formId,
      questionId: f.questionId,
      scope: 'job',
      expectedQuestionVersion: f.questionVersion,
      expectedAnswerId: latestIn(view, f)?.answerId,
      ...rest,
    })
  const withAnswer = (view: Questions, f: Field, answer: Revision): Questions => ({
    records: view.records.map((r) =>
      r.formId === formId && r.fieldId === f.fieldId ? { ...r, answer } : r,
    ),
  })
  const refresh = () => {
    for (const name of [
      'submission-questions',
      'submission-answer-history',
      'submission-form',
      'submission',
    ])
      void client.invalidateQueries({ queryKey: [name] })
  }
  const [refused, setRefused] = useState<Record<string, I18nString>>({})
  const { now, change, flush, ...saving } = useAutosave<Values, Questions>({
    name: 'answers:' + job.id + ':' + formId,
    queryKey: key,
    view: page.data && answers.data,
    read: () => {
      // The wording of a question can have changed too.
      void client.invalidateQueries({ queryKey: ['submission-form', job.id, formId] })
      return readAnswers()
    },
    saved: savedIn,
    merge: byField,
    send: async (next, before) => {
      let view = before
      const problems: typeof refused = {}
      const edits = unlike(next, savedIn(before))
      for (const f of usable) {
        const answer = edits[f.questionId]
        if (answer === undefined) continue
        try {
          const edit = nonempty(answer)
            ? ({ action: 'save', answer } as const)
            : ({ action: 'revoke' } as const)
          view = withAnswer(view, f, await post(view, f, edit))
        } catch (error) {
          if (error instanceof Error && error.name === 'ConflictError') throw error
          problems[f.questionId] = whatFailed(error, m.targets__saveFailed())
        }
      }
      setRefused(problems)
      if (!Object.keys(problems).length) return view
      // One refused answer keeps none of the others from being saved.
      client.setQueryData(key, view)
      throw new Error('Some answers were refused.')
    },
    onSaved: () => {
      refresh()
      if (receipt) void client.invalidateQueries({ queryKey: ['tracker'] })
    },
  })
  const typed = useTyped<string>(
    'answers-text:' + job.id + ':' + formId,
    (id, text) => {
      change((values) => ({ ...values, [id]: text.trim() }))
    },
    { ready: !!now },
  )
  const value = (f: Field): Answer => {
    const kept = now?.[f.questionId] ?? ''
    return Array.isArray(kept) ? kept : typed.text(f.questionId, kept)
  }
  // The person approves the answers on screen, so exactly those are saved and approved.
  const approveShown = async (chosen: Field[]) => {
    const shown = chosen.map((f) => [f, trimmed(value(f))] as const)
    typed.settle()
    let view = await flush()
    const kept = savedIn(view)
    if (shown.some(([f, answer]) => !alike(kept[f.questionId], answer)))
      throw refuse(m.targets__changedElsewhere())
    const ids: string[] = []
    for (const [f, answer] of shown) {
      if (!nonempty(answer)) continue
      if (!alike(latestIn(view, f)?.answer, answer))
        view = withAnswer(view, f, await post(view, f, { action: 'save', answer }))
      if (latestIn(view, f)?.state !== 'approved')
        view = withAnswer(view, f, await post(view, f, { action: 'approve', answer }))
      ids.push(latestIn(view, f)!.answerId)
    }
    return ids
  }
  const approve = useMutation({ mutationFn: approveShown, onSettled: refresh })
  const fill = useMutation({
    mutationFn: async () => {
      const ids = await approveShown(usable)
      if (!ids.length) throw refuse(m.flow__nothing())
      await request.mutateAsync({
        jobId: job.id,
        version: job.version,
        request: 'fill',
        formId,
        answerIds: ids,
      })
    },
    onSettled: refresh,
  })
  const working = fill.isPending || approve.isPending
  const edited = (f: Field) =>
    !!now && !alike(trimmed(value(f)), savedIn(answers.data!)[f.questionId])
  /** The earlier answer a field shows, until the person gives one for this job. */
  const offered = (f: Field) => (latest(f) || edited(f) ? undefined : f.suggestion)
  if (page.isError || answers.isError) return <p role="alert">{m.flow__error()}</p>
  if (!page.data || !answers.data) return m.job__loading()
  const waiting = usable.filter((f) => nonempty(value(f)) && latest(f)?.state !== 'approved')
  const sure = waiting.filter((f) => !offered(f)?.look)
  return (
    // A link's question wins over the place this page was last scrolled to.
    <div ref={land ? undefined : attachScroll} className="space-y-4">
      <div className="flex flex-wrap justify-end">
        <SheetReview />
      </div>
      <SavedAnswers
        jobId={job.id}
        waiting={sure.length}
        looks={waiting.length - sure.length}
        open={usable.filter((f) => !nonempty(value(f))).length}
        disabled={working}
        approve={() => approve.mutate(sure)}
        error={approve.error}
      />
      <div className="divide-y rounded-xl border bg-background px-5 shadow-sm">
        {fields.map((field, i) => {
          const verified = receipt?.fields.find((f) => f.fieldId === field.fieldId)
          const report = queued
            ? fillStatus.data?.progress?.fields.find((f) => f.number === i + 1)
            : verified && (!verified.answerId || verified.answerId === latest(field)?.answerId)
              ? { number: i + 1, state: 'filled' as const }
              : undefined
          const id = 'question-' + field.fieldId
          const answer = value(field)
          const problem = edited(field) ? refused[field.questionId] : undefined
          const mapped = !manualField(field) && !edited(field) && latest(field)?.resumeSource
          const suggested = !manualField(field) && offered(field)
          const prompt =
            entries.find((row) => row.fieldId === field.fieldId)?.observedQuestion || field.label
          const step = documentStep(field, prompt, job.cover === 'allowed')
          const target = step && steps.find((item) => item.step === step)
          const complete = step && job.completed.includes(step)
          const bySetting =
            !manualField(field) && !edited(field) && latest(field)?.origin === 'privacySetting'
          // One checkbox by itself has no options. Ticking it is the yes.
          const options =
            field.privacy && field.kind === 'checkbox' && !field.options.length
              ? ['Yes']
              : field.options
          const multi = field.kind === 'multiselect' || field.kind === 'checkbox'
          const selected = listed(answer)
          const text = Array.isArray(answer) ? answer.join('\n') : answer
          return (
            <div
              className="grid items-start gap-3 py-5 md:grid-cols-2 md:gap-8"
              key={field.fieldId}
              ref={field.fieldId === land?.fieldId ? land.ref : undefined}
            >
              <div className="space-y-1">
                <Label id={id + '-prompt'} htmlFor={manualField(field) ? undefined : id}>
                  {m.flow__numbered({ num: i + 1, question: prompt })}
                </Label>
                <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                  {field.required ? m.flow__required() : m.flow__optional()}
                  {!manualField(field) && !edited(field) && latest(field)?.state === 'approved' && (
                    <span>{m.forms__approved()}</span>
                  )}
                  {report && !edited(field) && <FieldStatus field={report} />}
                </div>
                {field.context && (
                  <p className="text-xs leading-5 text-muted-foreground">{asI18n(field.context)}</p>
                )}
              </div>
              <div className="min-w-0 space-y-1.5">
                {mapped && (
                  <div className="text-right text-xs font-medium text-primary">
                    {m.flow__fromResume()}
                  </div>
                )}
                {bySetting && latest(field)?.state === 'approved' && (
                  <div className="text-right">
                    <Button asChild size="inline" variant="link">
                      <Link to="/app/settings" search={{ focus: 'privacy' }}>
                        {m.flow__bySetting()}
                      </Link>
                    </Button>
                  </div>
                )}
                {suggested && (
                  <AnswerOrigin
                    suggestion={suggested}
                    prompt={prompt}
                    disabled={working}
                    approve={() => approve.mutate([field])}
                  />
                )}
                {target && (
                  <Button asChild size="sm" variant={complete ? 'success' : 'default'}>
                    <Link
                      to={target.to}
                      search={{ jobId: job.id }}
                      aria-describedby={id + '-prompt'}
                      title={target.label}
                    >
                      {complete ? <Check /> : <target.Icon />}
                      {complete
                        ? m.flow__documentReady()
                        : step === 'resume'
                          ? m.gen__resume()
                          : m.flow__generateLetter()}
                    </Link>
                  </Button>
                )}
                {manualField(field) ? (
                  <div className="flex items-center gap-2 rounded-md bg-muted p-3 text-sm text-muted-foreground">
                    <ShieldAlert className="size-4 shrink-0" />
                    {target
                      ? m.flow__file()
                      : /auto[ -]?fill/i.test(prompt)
                        ? m.flow__skipAutofill()
                        : m.flow__manual()}
                  </div>
                ) : options.length && multi ? (
                  <div className="space-y-2" role="group" aria-label={field.label}>
                    {options.map((option, n) => (
                      <Label key={option} className="items-start">
                        <Checkbox
                          disabled={working}
                          id={n ? id + '-' + n : id}
                          checked={selected.includes(option)}
                          onCheckedChange={(v) =>
                            change(
                              ({ [field.questionId]: picked = [], ...rest }) => {
                                const others = listed(picked).filter((o) => o !== option)
                                return {
                                  ...rest,
                                  [field.questionId]: v ? [...others, option] : others,
                                }
                              },
                              { quick: true },
                            )
                          }
                        />
                        {asI18n(option)}
                      </Label>
                    ))}
                  </div>
                ) : field.options.length ? (
                  <NativeSelect
                    id={id}
                    disabled={working}
                    value={text}
                    onChange={(event) => {
                      const { value } = event.target
                      change((values) => ({ ...values, [field.questionId]: value }), {
                        quick: true,
                      })
                    }}
                  >
                    <NativeSelectOption value="">{m.flow__pick()}</NativeSelectOption>
                    {field.options.map((option) => (
                      <NativeSelectOption key={option} value={option}>
                        {asI18n(option)}
                      </NativeSelectOption>
                    ))}
                  </NativeSelect>
                ) : field.kind === 'textarea' ? (
                  <Textarea
                    id={id}
                    rows={4}
                    disabled={working}
                    value={text}
                    maxLength={4000}
                    aria-invalid={!!problem}
                    aria-describedby={problem && id + '-refused'}
                    onChange={(event) => typed.type(field.questionId, event.target.value)}
                    onBlur={() => typed.leave(field.questionId)}
                  />
                ) : (
                  <Input
                    id={id}
                    disabled={working}
                    type={
                      ['email', 'url', 'date', 'number', 'tel'].includes(field.kind)
                        ? field.kind
                        : 'text'
                    }
                    value={text}
                    maxLength={4000}
                    aria-invalid={!!problem}
                    aria-describedby={problem && id + '-refused'}
                    onChange={(event) => typed.type(field.questionId, event.target.value)}
                    onBlur={() => typed.leave(field.questionId)}
                  />
                )}
                {problem && (
                  <p id={id + '-refused'} role="alert" className="text-sm text-destructive">
                    {problem}
                  </p>
                )}
              </div>
            </div>
          )
        })}
      </div>
      <div className="sticky bottom-0 flex flex-wrap items-center gap-2 rounded-lg border bg-background p-3 shadow-sm">
        <span className="me-auto max-w-lg text-xs leading-5 text-muted-foreground">
          {m.flow__fillHint()}
        </span>
        <SaveState {...saving} saved={usable.some(latest)} />
        {fill.isError && (
          <span role="alert" className="text-sm text-destructive">
            {whatFailed(fill.error, m.flow__fillError())}
          </span>
        )}
        <Button
          disabled={working || !!queued || !!refusal || !usable.some((f) => nonempty(value(f)))}
          onClick={() => fill.mutate()}
        >
          {m.flow__fill()}
        </Button>
      </div>
    </div>
  )
}

/** Where a filled answer is from, and what to look at before the person approves it. */
function AnswerOrigin({
  suggestion: { from, company, scope, sourceLabel, look },
  prompt,
  disabled,
  approve,
}: {
  suggestion: NonNullable<Field['suggestion']>
  prompt: string
  disabled: boolean
  approve: () => void
}) {
  const named = (text: ComponentProps<typeof CompanyIn>['text']) => (
    <CompanyIn size="words-xs" text={text} name={company ?? undefined} />
  )
  const origin =
    from === 'resume'
      ? m.fill__resume()
      : from === 'draft'
        ? company
          ? named((company) => m.fill__draft({ company }))
          : m.fill__ownDraft()
        : company && scope === 'job'
          ? named((company) => m.fill__from({ company }))
          : m.fill__saved()
  return (
    <div className="space-y-1 text-xs">
      <p className="flex items-center justify-end gap-1 text-right font-medium text-primary">
        <History className="size-3.5 shrink-0" aria-hidden="true" />
        <span>{origin}</span>
      </p>
      {sourceLabel && !sameWords(sourceLabel, prompt) && (
        <p className="text-right text-muted-foreground">
          {m.fill__asked({ question: sourceLabel })}
        </p>
      )}
      {look && (
        <div className="flex flex-wrap items-center gap-2 rounded-md bg-muted p-2">
          <p className="me-auto">{look === 'name' ? m.fill__name() : m.fill__differs()}</p>
          <Button size="sm" variant="outline" disabled={disabled} onClick={approve}>
            {m.fill__approveOne()}
          </Button>
        </div>
      )}
    </div>
  )
}
const sameWords = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase()

const readFill = (jobId: string) => desktop.post('/forms/fill/read', { jobId })
/** What earlier answers filled, with the one approval for all of it and a way to look again. */
function SavedAnswers({
  jobId,
  waiting,
  looks,
  open,
  disabled,
  approve,
  error,
}: {
  jobId: string
  waiting: number
  looks: number
  open: number
  disabled: boolean
  approve: () => void
  error: Error | null
}) {
  const client = useQueryClient()
  const key = ['answer-fill', jobId]
  const { data } = useQuery({
    queryKey: key,
    queryFn: () => readFill(jobId),
    retry: false,
    // A capture, or the main thread, starts one too.
    refetchInterval: ({ state }) => (state.data?.run?.state === 'running' ? 3000 : 20_000),
  })
  const run = data?.run
  const news = run && [run.runId, run.state, run.filled].join()
  useEffect(() => {
    if (news) void client.invalidateQueries({ queryKey: ['submission-form', jobId] })
  }, [client, news, jobId])
  const start = useMutation({
    mutationFn: () => desktop.post('/forms/fill/start', { jobId }),
    // Stays pending until the page knows the run.
    onSuccess: () => client.invalidateQueries({ queryKey: key }),
  })
  const running = start.isPending || run?.state === 'running'
  if (!waiting && !looks && !open) return null
  const lines = [
    waiting === 1 ? m.fill__waitingOne() : waiting > 1 && m.fill__waiting({ count: waiting }),
    looks === 1 ? m.fill__looksOne() : looks > 1 && m.fill__looks({ count: looks }),
    open === 1 ? m.fill__openOne() : open > 1 && m.fill__open({ count: open }),
    running
      ? m.fill__running()
      : !!open && run?.state === 'failed' && !start.isError && m.fill__failed(),
  ].flatMap((line) => line || [])
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-lg border bg-background p-3 text-sm shadow-sm">
      <p role="status" className="me-auto max-w-prose">
        {lines.map((line) => (
          <span key={line} className="me-1">
            {line}
          </span>
        ))}
      </p>
      {(error || start.isError) && (
        <p role="alert" className="text-destructive">
          {whatFailed(error ?? start.error, m.flow__error())}
        </p>
      )}
      {open > 0 && (
        <Button
          size="sm"
          variant="outline"
          disabled={disabled || running}
          onClick={() => start.mutate()}
        >
          {m.fill__start()}
        </Button>
      )}
      {waiting > 0 && (
        <Button size="sm" disabled={disabled} onClick={approve}>
          <Check />
          {m.fill__approveAll()}
        </Button>
      )}
    </div>
  )
}

function FormReview({ jobId, formId }: { jobId: string; formId: string }) {
  const query = useQuery({
    queryKey: ['submission-form', jobId, formId],
    queryFn: () => readForm(jobId, formId),
    gcTime: 0,
    retry: false,
  })
  const [selected, setSelected] = useState('')
  const form = query.data
  const field = form?.fields.find((item) => item.fieldId === selected) ?? form?.fields[0]

  if (!form) {
    return (
      <p role={query.isError ? 'alert' : 'status'}>
        {query.isError ? m.forms__readError() : m.job__loading()}
      </p>
    )
  }

  return (
    <div className="grid items-start gap-4 lg:grid-cols-2">
      <Card>
        <CardHeader>
          <CardTitle>{m.forms__snapshot()}</CardTitle>
          <CardDescription>
            {m.forms__snapshotLabel({
              date: capturedDate(form.capturedAt),
              count: form.fieldCount,
            })}
          </CardDescription>
        </CardHeader>
        <CardContent>
          <iframe
            className="h-120 w-full rounded-md border"
            title={m.forms__snapshot()}
            srcDoc={form.html}
            sandbox=""
            referrerPolicy="no-referrer"
          />
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>{m.forms__questions()}</CardTitle>
          <CardDescription>{m.forms__answerReview()}</CardDescription>
        </CardHeader>
        <CardContent layout="stack">
          <div className="space-y-2">
            <Label htmlFor="submission-question">{m.forms__question()}</Label>
            <NativeSelect
              id="submission-question"
              value={field?.fieldId ?? ''}
              disabled={!field}
              onChange={(event) => setSelected(event.currentTarget.value)}
              className="max-w-80"
            >
              {form.fields.map((item) => (
                <NativeSelectOption key={item.fieldId} value={item.fieldId}>
                  {item.required
                    ? m.forms__requiredLabel({ label: item.label })
                    : asI18n(item.label)}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          </div>
          {field && (
            <QuestionReview key={field.fieldId} jobId={jobId} formId={formId} field={field} />
          )}
        </CardContent>
      </Card>
    </div>
  )
}

const newest = (answers: Revision[], scope: Scope) =>
  answers.filter((item) => item.scope === scope).sort((a, b) => b.revision - a.revision)[0] as
    | Revision
    | undefined

function QuestionReview({ jobId, formId, field }: { jobId: string; formId: string; field: Field }) {
  const [scope, setScope] = useState<Scope>('job')
  const scopeId = useId()
  const historyKey = ['submission-answer-history', jobId, formId, field.questionId] as const
  const privateField = field.classification === 'sensitive' || field.classification === 'blocked'
  const history = useQuery({
    queryKey: historyKey,
    queryFn: () => readHistory(jobId, formId, field.questionId),
    enabled: !privateField,
    gcTime: 0,
    retry: false,
  })
  if (privateField) {
    return (
      <div className="flex items-start gap-2 rounded-md border p-3 text-sm text-muted-foreground">
        <ShieldAlert className="size-4 shrink-0" aria-hidden="true" />
        <p>{m.forms__private()}</p>
      </div>
    )
  }
  const revisions = history.data?.answers ?? []
  const reusable = field.classification === 'professional'
  return (
    <>
      {field.context && <p className="text-sm text-muted-foreground">{asI18n(field.context)}</p>}
      {field.suggestion && (
        <div className="space-y-1 rounded-md border bg-muted/40 p-3">
          <p className="text-sm font-medium">{m.forms__suggestion()}</p>
          <p className="whitespace-pre-wrap text-sm">{answerText(field.suggestion.answer)}</p>
          <p className="text-xs text-muted-foreground">
            {field.suggestion.requiresReview
              ? m.forms__checkSuggestion()
              : scopeLabel(field.suggestion.scope)}
          </p>
        </div>
      )}
      <div className="space-y-2">
        <Label htmlFor={scopeId}>{m.forms__scope()}</Label>
        <NativeSelect
          id={scopeId}
          disabled={!reusable || history.isFetching}
          value={scope}
          onChange={(event) =>
            setScope(event.currentTarget.value === 'global' && reusable ? 'global' : 'job')
          }
        >
          <NativeSelectOption value="job">{m.forms__scopeJob()}</NativeSelectOption>
          {reusable && (
            <NativeSelectOption value="global">{m.forms__scopeGlobal()}</NativeSelectOption>
          )}
        </NativeSelect>
        {scope === 'global' && (
          <p className="text-xs text-muted-foreground">{m.forms__scopeHelp()}</p>
        )}
      </div>
      {history.isError ? (
        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={() => {
            void history.refetch()
          }}
        >
          {m.forms__historyError()}
        </Button>
      ) : history.isPending ? (
        <p role="status">{m.job__loading()}</p>
      ) : (
        <AnswerEditor
          key={scope}
          jobId={jobId}
          formId={formId}
          field={field}
          scope={scope}
          history={history.data}
          historyKey={historyKey}
        />
      )}
      {!!revisions.length && (
        <Disclosure panel view="forms:history" label={m.forms__history()}>
          <ol className="mt-2 max-h-80 divide-y overflow-auto">
            {revisions.map((revision) => (
              <li className="space-y-1 py-2 text-sm" key={revision.answerId}>
                <p className="text-xs text-muted-foreground">
                  {m.forms__revisionLabel({
                    revision: revision.revision,
                    date: capturedDate(revision.changedAt),
                    state: revisionLabel(revision.state),
                    scope: scopeLabel(revision.scope),
                  })}
                </p>
                {revision.answer && (
                  <p className="whitespace-pre-wrap">{answerText(revision.answer)}</p>
                )}
              </li>
            ))}
          </ol>
        </Disclosure>
      )}
    </>
  )
}

function AnswerEditor({
  jobId,
  formId,
  field,
  scope,
  history,
  historyKey,
}: {
  jobId: string
  formId: string
  field: Field
  scope: Scope
  history: Answers
  historyKey: readonly string[]
}) {
  const client = useQueryClient()
  const answerId = useId()
  const multi =
    field.kind === 'multiselect' || (field.kind === 'checkbox' && field.options.length > 1)
  const latest = newest(history.answers, scope)
  const savedIn = ({ answers }: Answers) => ({
    answer: newest(answers, scope)?.answer ?? (field.kind === 'multiselect' ? [] : ''),
  })
  const post = async (view: Answers, action: 'save' | 'approve' | 'revoke', answer?: Answer) => {
    const revision = await desktop.post('/forms/answers', {
      jobId,
      formId,
      questionId: field.questionId,
      scope,
      action,
      answer,
      expectedAnswerId: newest(view.answers, scope)?.answerId,
      expectedQuestionVersion: field.questionVersion,
    })
    const others = view.answers.filter((each) => each.answerId !== revision.answerId)
    return { answers: [revision, ...others] }
  }
  const refresh = () => {
    for (const queryKey of [
      historyKey,
      ['submission', jobId],
      ['submission-form', jobId, formId],
      ['approved-form-evidence'],
      ['submission-questions'],
    ])
      void client.invalidateQueries({ queryKey })
  }
  const name = [scope === 'global' ? scope : jobId, field.questionId].join(':')
  const { now, change, flush, ...saving } = useAutosave<{ answer: Answer }, Answers>({
    name: 'answer:' + name,
    queryKey: historyKey,
    view: history,
    read: () => {
      // The wording of the question can have changed too.
      void client.invalidateQueries({ queryKey: ['submission-form', jobId, formId] })
      void client.invalidateQueries({ queryKey: ['submission-questions'] })
      return readHistory(jobId, formId, field.questionId)
    },
    saved: savedIn,
    merge: byField,
    send: async ({ answer }, view) => {
      if (alike(answer, savedIn(view).answer)) return view
      return nonempty(answer) ? post(view, 'save', answer) : post(view, 'revoke')
    },
    onSaved: refresh,
  })
  const typed = useTyped<'answer'>('answer-text:' + name, (_field, text) => {
    change(() => ({ answer: text.trim() }))
  })
  const kept = now?.answer ?? ''
  const draft = Array.isArray(kept) ? kept : typed.text('answer', kept)
  const decide = useMutation({
    mutationFn: async (action: 'approve' | 'revoke') => {
      const shown = trimmed(draft)
      typed.settle()
      const view = await flush()
      // The yes is for the answer on screen, and the server checks that it is the saved one.
      if (action === 'approve' && !alike(savedIn(view).answer, shown))
        throw refuse(m.targets__changedElsewhere())
      const next = await post(view, action, action === 'approve' ? shown : undefined)
      client.setQueryData(historyKey, next)
    },
    onSettled: refresh,
  })
  const edited = !alike(trimmed(draft), savedIn(history).answer)
  return (
    <div className="space-y-2">
      {field.options.length && multi ? (
        <fieldset className="space-y-2" disabled={decide.isPending}>
          <legend className="text-sm font-medium">{m.forms__answer()}</legend>
          <div className="flex flex-wrap gap-2">
            {field.options.map((option) => {
              const selected = listed(draft)
              const checked = selected.includes(option)
              return (
                <Button
                  type="button"
                  size="sm"
                  variant={checked ? 'default' : 'outline'}
                  key={option}
                  aria-pressed={checked}
                  onClick={() =>
                    change(
                      ({ answer }) => {
                        const others = listed(answer).filter((item) => item !== option)
                        return { answer: checked ? others : [...others, option] }
                      },
                      { quick: true },
                    )
                  }
                >
                  {asI18n(option)}
                </Button>
              )
            })}
          </div>
        </fieldset>
      ) : (
        <>
          <Label htmlFor={answerId}>{m.forms__answer()}</Label>
          {field.options.length > 0 ? (
            <NativeSelect
              className="max-w-80"
              id={answerId}
              value={answerText(draft)}
              disabled={decide.isPending}
              onChange={(event) => {
                const { value } = event.currentTarget
                change(() => ({ answer: value }), { quick: true })
              }}
            >
              <NativeSelectOption value="">{m.forms__chooseOption()}</NativeSelectOption>
              {field.options.map((option) => (
                <NativeSelectOption key={option} value={option}>
                  {asI18n(option)}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          ) : (
            <Textarea
              id={answerId}
              value={answerText(draft)}
              maxLength={4000}
              disabled={decide.isPending}
              onChange={(event) => {
                decide.reset()
                typed.type('answer', event.currentTarget.value)
              }}
              onBlur={() => typed.leave('answer')}
            />
          )}
        </>
      )}
      {field.suggestion && (
        <Button
          size="sm"
          type="button"
          variant="ghost"
          disabled={decide.isPending}
          onClick={() => {
            const { suggestion } = field
            if (suggestion) change(() => ({ answer: suggestion.answer }))
          }}
        >
          {m.forms__useSuggestion()}
        </Button>
      )}
      <SaveState {...saving} saved={!!latest} />
      <div className="flex flex-wrap items-center gap-2">
        <Button
          size="sm"
          type="button"
          variant="outline"
          disabled={!nonempty(draft) || (latest?.state !== 'draft' && !edited) || decide.isPending}
          onClick={() => decide.mutate('approve')}
        >
          {m.forms__approve()}
        </Button>
        <Button
          size="sm"
          type="button"
          variant="ghost"
          disabled={latest?.state !== 'approved' || decide.isPending}
          onClick={() => decide.mutate('revoke')}
        >
          {m.forms__revoke()}
        </Button>
        {latest && (
          <span className="flex items-center gap-1 text-xs text-muted-foreground">
            <History className="size-3" aria-hidden="true" />
            {edited ? m.forms__draft() : revisionLabel(latest.state)}
          </span>
        )}
      </div>
      {decide.isError && (
        <p role="alert" className="text-sm text-destructive">
          {whatFailed(decide.error, m.forms__saveError())}
        </p>
      )}
    </div>
  )
}
