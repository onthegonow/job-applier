import { problem } from '@/lib/preview'
import { Disclosure } from '@/components/Disclosure'
import { Link, useSearch } from '@tanstack/react-router'
import { useNavItems } from '@/components/layout/nav'
import { documentStep } from '@/lib/form-document'
import { readPane, writePane, usePaneScroll } from '@/lib/pane'
import { focused, useLanding } from '@/lib/landing'
import { JobIdLink } from '@/components/ListingLink'
import { CompanyLink } from '@/components/CompanySheet'
import { useCallback, useEffect, useEffectEvent, useId, useMemo, useRef, useState } from 'react'
import type { ColumnDef } from '@tanstack/react-table'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Check, ExternalLink, History, ShieldAlert } from 'lucide-react'
import { Button } from '@project/blocks/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@project/blocks/ui/card'
import { Label } from '@project/blocks/ui/label'
import { NativeSelect, NativeSelectOption } from '@project/blocks/ui/native-select'
import { Textarea } from '@project/blocks/ui/textarea'
import { desktop, usePendingEdit } from '@/lib/desktop'
import { isSubmitted, useJob, useChange, type Job } from '@/lib/tracker'
import { AssistantNotice } from '@/components/AssistantNotice'
import { useAutomationRefusal } from '@/lib/provider'
import { FieldStatus, useCodexStatus } from '@/components/editor/CodexStatus'
import { Checkbox } from '@project/blocks/ui/checkbox'
import { Input } from '@project/blocks/ui/input'
import { DataTable } from '@/components/DataTable'
import { asI18n, m } from '@/i18n/messages'

const readQuestions = () => desktop.get('/forms/questions', {})
const readForms = (jobId: string) => desktop.get('/forms/jobs/:jobId', { jobId })
const readForm = (jobId: string, formId: string) =>
  desktop.get('/forms/jobs/:jobId/:formId', { jobId, formId })
const readHistory = (jobId: string, formId: string, questionId: string) =>
  desktop.get('/forms/jobs/:jobId/:formId/history', { jobId, formId, questionId })

type QuestionRow = Awaited<ReturnType<typeof readQuestions>>['records'][number]
type Form = Awaited<ReturnType<typeof readForm>>
type Field = Form['fields'][number]
type Revision = Awaited<ReturnType<typeof readHistory>>['answers'][number]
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
      <Disclosure panel label={m.flow__library()}>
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
    queryKey: ['submission-questions'],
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
            <CatalogQuestion key={row.original.questionVersion} row={row.original} />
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
  const [value, setValue] = useState(row.question)
  usePendingEdit(editing && value !== row.question)
  const client = useQueryClient()
  const save = useMutation({
    mutationFn: (text: string) =>
      desktop.post('/forms/questions', {
        questionId: row.questionId,
        expectedQuestionVersion: row.questionVersion,
        text,
      }),
    onSuccess: async () => {
      await Promise.all([
        client.invalidateQueries({ queryKey: ['submission-questions'] }),
        client.invalidateQueries({ queryKey: ['submission-form'] }),
        client.invalidateQueries({ queryKey: ['submission-answer-history'] }),
        client.invalidateQueries({ queryKey: ['approved-form-evidence'] }),
      ])
      setEditing(false)
    },
  })
  const text = value.trim()
  const canEdit = row.classification !== 'sensitive' && row.classification !== 'blocked'

  return (
    <div className="min-w-48 max-w-lg space-y-1">
      {editing ? (
        <form
          className="space-y-2"
          onSubmit={(event) => {
            event.preventDefault()
            if (text && text !== row.question) save.mutate(text)
          }}
        >
          <Textarea
            aria-label={m.forms__editQuestion()}
            value={value}
            maxLength={800}
            disabled={save.isPending}
            onChange={(event) => setValue(event.currentTarget.value)}
          />
          <div className="flex flex-wrap gap-2">
            <Button
              type="submit"
              size="sm"
              disabled={!text || text === row.question || save.isPending}
            >
              {m.forms__saveQuestion()}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={save.isPending}
              onClick={() => setEditing(false)}
            >
              {m.forms__cancel()}
            </Button>
          </div>
          {save.isError && (
            <p role="alert" className="text-xs text-destructive">
              {m.forms__saveError()}
            </p>
          )}
        </form>
      ) : (
        <>
          <p className="whitespace-pre-wrap">{asI18n(row.question)}</p>
          {row.observedQuestion !== row.question && (
            <p className="text-xs text-muted-foreground">
              {m.forms__originalQuestion({ text: row.observedQuestion })}
            </p>
          )}
          {canEdit && (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => {
                setValue(row.question)
                save.reset()
                setEditing(true)
              }}
            >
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
        <h1 className="me-auto text-xl font-semibold">{m.flow__formName()}</h1>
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
          <Disclosure panel label={m.flow__advanced()}>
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
    /\b(consent|privacy policy|acknowledge|certify|agree to|terms of)\b/i.test(field.label)
  )
}
type Values = Record<string, Answer>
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
  const change = useChange()
  const page = useQuery({
    queryKey: ['submission-form', job.id, formId],
    queryFn: () => readForm(job.id, formId),
    retry: false,
  })
  const answers = useQuery({
    queryKey: ['submission', job.id, formId],
    queryFn: () => desktop.get('/forms/questions', { jobId: job.id }),
    retry: false,
  })
  const steps = useNavItems()
  const trackScroll = usePaneScroll('submission:' + job.id + ':' + formId)
  const attachScroll = useCallback(
    (node: HTMLDivElement | null) => trackScroll(node?.closest('main') ?? null),
    [trackScroll],
  )
  const key = ['field-edits', job.id, formId]
  const [edits, set] = useState<Values>(() => client.getQueryData<Values>(key) ?? {})
  const [failed, fail] = useState('')
  const [saved, mark] = useState(false)
  const [working, lock] = useState(false)
  const queued = job.requests.find((r) => r.kind === 'fill' && r.formId === formId)
  const receipt = job.verifiedPages?.find((p) => p.formId === formId)
  const fillStatus = useCodexStatus(job.id, queued?.token, false)
  const entries = answers.data?.records.filter((r) => r.formId === formId) ?? []
  const fields = page.data?.fields ?? []
  const latest = (f: Field) => {
    const a = entries.find((r) => r.fieldId === f.fieldId)?.answer
    return a?.scope === 'job' ? a : undefined
  }
  const value = (f: Field): Answer =>
    edits[f.questionId] ?? (latest(f) ? (latest(f)?.answer ?? '') : (f.suggestion?.answer ?? ''))
  const manualField = (f: Field) =>
    manual(f) ||
    fields.filter((x) => x.questionId === f.questionId).length > 1 ||
    /\b(privacy policy|consent|certify|acknowledge|agree to|terms of)\b/i.test(
      entries.find((r) => r.fieldId === f.fieldId)?.observedQuestion ?? '',
    )
  const usable = fields.filter((f) => !manualField(f))
  function update(field: Field, answer: Answer) {
    const next = { ...edits, [field.questionId]: answer }
    set(next)
    client.setQueryData(key, next)
    mark(false)
    fail('')
  }
  const dirty = Object.keys(edits).length > 0
  const [saving, setSaving] = useState(false)
  const ready = !!page.data && !!answers.data
  usePendingEdit(dirty || saving)
  async function save(fill: boolean, automatic = false) {
    if (saving) return
    setSaving(true)
    lock(!automatic)
    fail('')
    mark(false)
    const ids: string[] = []
    try {
      for (const f of usable) {
        if (automatic && !Object.hasOwn(edits, f.questionId)) continue
        const answer = value(f)
        const previous = latest(f)
        const input = {
          jobId: job.id,
          formId,
          questionId: f.questionId,
          scope: 'job' as const,
          expectedQuestionVersion: f.questionVersion,
        }
        if (!nonempty(answer)) {
          if ((previous?.answer || f.suggestion) && Object.hasOwn(edits, f.questionId))
            await desktop.post('/forms/answers', {
              ...input,
              action: 'revoke',
              expectedAnswerId: previous?.answerId,
            })
          continue
        }
        const rev =
          previous && JSON.stringify(previous.answer) === JSON.stringify(answer)
            ? previous
            : await desktop.post('/forms/answers', {
                ...input,
                action: 'save',
                answer,
                expectedAnswerId: previous?.answerId,
              })
        if (fill) {
          const approved =
            rev.state === 'approved'
              ? rev
              : await desktop.post('/forms/answers', {
                  ...input,
                  action: 'approve',
                  expectedAnswerId: rev.answerId,
                })
          ids.push(approved.answerId)
        }
      }
      if (fill && ids.length)
        await change.mutateAsync({
          jobId: job.id,
          version: job.version,
          request: 'fill',
          formId,
          answerIds: ids,
        })
      if (fill && !ids.length) fail(m.flow__nothing())
      else mark(!fill)
      await answers.refetch({ throwOnError: true })
      if (receipt && dirty) void client.invalidateQueries({ queryKey: ['tracker'] })
      const retain = (values: Values) =>
        Object.fromEntries(Object.entries(values).filter(([id, v]) => edits[id] !== v))
      client.setQueryData<Values>(key, (current) => retain(current ?? {}))
      set(retain)
    } catch {
      fail(m.flow__fillError())
      await answers.refetch()
    } finally {
      lock(false)
      setSaving(false)
      for (const k of [
        'submission-questions',
        'submission-answer-history',
        'submission-form',
        'submission',
      ])
        void client.invalidateQueries({ queryKey: [k] })
    }
  }
  const autosave = useEffectEvent(() => void save(false, true))
  useEffect(() => {
    if (!dirty || !ready || saving || failed) return
    const timer = setTimeout(() => autosave(), 400)
    return () => clearTimeout(timer)
  }, [dirty, edits, ready, saving, failed])
  if (page.isError || answers.isError) return <p role="alert">{m.flow__error()}</p>
  if (!page.data || !answers.data) return m.job__loading()
  return (
    // A link's question wins over the place this page was last scrolled to.
    <div ref={land ? undefined : attachScroll} className="space-y-4">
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
          const mapped =
            !manualField(field) &&
            !Object.hasOwn(edits, field.questionId) &&
            latest(field)?.resumeSource
          const suggested =
            !manualField(field) &&
            !latest(field) &&
            !Object.hasOwn(edits, field.questionId) &&
            field.suggestion
          const prompt =
            entries.find((row) => row.fieldId === field.fieldId)?.observedQuestion || field.label
          const step = documentStep(field, prompt, job.cover === 'allowed')
          const target = step && steps.find((item) => item.step === step)
          const complete = step && job.completed.includes(step)
          const multi = field.kind === 'multiselect' || field.kind === 'checkbox'
          const selected = Array.isArray(answer) ? answer : answer ? [answer] : []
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
                  {report && !Object.hasOwn(edits, field.questionId) && (
                    <FieldStatus field={report} />
                  )}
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
                {suggested && (
                  <div
                    className="flex items-center justify-end gap-1 text-right text-xs font-medium text-primary"
                    title={suggested.sourceLabel}
                  >
                    <History className="size-3.5" aria-hidden="true" />
                    {m.flow__suggested()}
                  </div>
                )}
                {target && (
                  <Button asChild size="sm" variant={complete ? 'success' : 'default'}>
                    <Link
                      to={target.to}
                      search={{ jobId: job.id }}
                      disabled={saving || dirty}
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
                        : /^privacy (policy|notice)/i.test(prompt)
                          ? m.flow__automatic()
                          : m.flow__manual()}
                  </div>
                ) : field.options.length && multi ? (
                  <div className="space-y-2" role="group" aria-label={field.label}>
                    {field.options.map((option, n) => (
                      <Label key={option} className="items-start">
                        <Checkbox
                          disabled={working}
                          id={n ? id + '-' + n : id}
                          checked={selected.includes(option)}
                          onCheckedChange={(v) =>
                            update(
                              field,
                              v ? [...selected, option] : selected.filter((o) => o !== option),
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
                    onChange={(event) => update(field, event.target.value)}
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
                    onChange={(event) => update(field, event.target.value)}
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
                    onChange={(event) => update(field, event.target.value)}
                  />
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
        {(saving || (dirty && !failed)) && (
          <span role="status" className="text-sm">
            {m.job__saving()}
          </span>
        )}
        {saved && !queued && !saving && !dirty && (
          <span role="status" className="text-sm">
            {m.flow__saved()}
          </span>
        )}
        {failed && (
          <span role="alert" className="text-sm text-destructive">
            {asI18n(failed)}
          </span>
        )}
        <Button variant="outline" disabled={saving} onClick={() => void save(false)}>
          {m.flow__answers()}
        </Button>
        <Button
          disabled={saving || !!queued || !!refusal || !usable.some((f) => nonempty(value(f)))}
          onClick={() => void save(true)}
        >
          {m.flow__fill()}
        </Button>
      </div>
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
  const latest = revisions
    .filter((item) => item.scope === scope)
    .sort((a, b) => b.revision - a.revision)[0]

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
          key={scope + (latest?.answerId ?? '')}
          jobId={jobId}
          formId={formId}
          field={field}
          scope={scope}
          latest={latest}
          historyKey={historyKey}
        />
      )}
      {!!revisions.length && (
        <Disclosure panel label={m.forms__history()}>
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
  latest,
  historyKey,
}: {
  jobId: string
  formId: string
  field: Field
  scope: Scope
  latest?: Revision
  historyKey: readonly string[]
}) {
  const client = useQueryClient()
  const answerId = useId()
  const [draft, setDraft] = useState<Answer>(
    latest?.answer ?? (field.kind === 'multiselect' ? [] : ''),
  )
  const multi =
    field.kind === 'multiselect' || (field.kind === 'checkbox' && field.options.length > 1)
  const changed =
    JSON.stringify(draft) !==
    JSON.stringify(latest?.answer ?? (field.kind === 'multiselect' ? [] : ''))
  const valid = Array.isArray(draft) ? draft.length > 0 : draft.trim().length > 0
  const revision = useMutation({
    mutationFn: (action: 'save' | 'approve' | 'revoke') =>
      desktop.post('/forms/answers', {
        jobId,
        formId,
        questionId: field.questionId,
        scope,
        action,
        answer: action === 'save' ? draft : undefined,
        expectedAnswerId: latest?.answerId,
        expectedQuestionVersion: field.questionVersion,
      }),
    onSuccess: async () => {
      await Promise.all([
        client.invalidateQueries({ queryKey: historyKey }),
        client.invalidateQueries({ queryKey: ['submission', jobId] }),
        client.invalidateQueries({ queryKey: ['submission-form', jobId, formId] }),
        client.invalidateQueries({ queryKey: ['approved-form-evidence'] }),
        client.invalidateQueries({ queryKey: ['submission-questions'] }),
      ])
    },
  })

  const pending = changed && (valid || !!latest?.answer)
  usePendingEdit(pending || revision.isPending)
  const { mutate, isPending, isError } = revision
  useEffect(() => {
    if (!pending || isPending || isError) return
    const timer = setTimeout(() => mutate(valid ? 'save' : 'revoke'), 500)
    return () => clearTimeout(timer)
  }, [draft, pending, valid, mutate, isPending, isError])
  return (
    <div className="space-y-2">
      {field.options.length && multi ? (
        <fieldset className="space-y-2" disabled={revision.isPending}>
          <legend className="text-sm font-medium">{m.forms__answer()}</legend>
          <div className="flex flex-wrap gap-2">
            {field.options.map((option) => {
              const selected = Array.isArray(draft) ? draft : draft ? [draft] : []
              const checked = selected.includes(option)
              return (
                <Button
                  type="button"
                  size="sm"
                  variant={checked ? 'default' : 'outline'}
                  key={option}
                  aria-pressed={checked}
                  onClick={() =>
                    setDraft(
                      checked ? selected.filter((item) => item !== option) : [...selected, option],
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
              disabled={revision.isPending}
              onChange={(event) => setDraft(event.currentTarget.value)}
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
              disabled={revision.isPending}
              onChange={(event) => setDraft(event.currentTarget.value)}
            />
          )}
        </>
      )}
      {field.suggestion && (
        <Button
          size="sm"
          type="button"
          variant="ghost"
          disabled={revision.isPending}
          onClick={() => {
            if (field.suggestion) setDraft(field.suggestion.answer)
          }}
        >
          {m.forms__useSuggestion()}
        </Button>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Button
          size="sm"
          type="button"
          disabled={!valid || !changed || revision.isPending}
          onClick={() => revision.mutate('save')}
        >
          {m.forms__save()}
        </Button>
        <Button
          size="sm"
          type="button"
          variant="outline"
          disabled={latest?.state !== 'draft' || changed || revision.isPending}
          onClick={() => revision.mutate('approve')}
        >
          {m.forms__approve()}
        </Button>
        <Button
          size="sm"
          type="button"
          variant="ghost"
          disabled={latest?.state !== 'approved' || revision.isPending}
          onClick={() => revision.mutate('revoke')}
        >
          {m.forms__revoke()}
        </Button>
        {latest && (
          <span className="flex items-center gap-1 text-xs text-muted-foreground">
            <History className="size-3" aria-hidden="true" />
            {revisionLabel(latest.state)}
          </span>
        )}
      </div>
      {revision.isError && (
        <p role="alert" className="text-sm text-destructive">
          {m.forms__saveError()}
        </p>
      )}
    </div>
  )
}
