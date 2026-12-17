import { useEffect, useId, useMemo, useRef, useState } from 'react'
import type { ColumnDef } from '@tanstack/react-table'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Copy, History, ShieldAlert } from 'lucide-react'
import { Button } from '@project/blocks/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@project/blocks/ui/card'
import { Label } from '@project/blocks/ui/label'
import { NativeSelect } from '@project/blocks/ui/native-select'
import { Textarea } from '@project/blocks/ui/textarea'
import { desktop } from '@/lib/desktop'
import { useJob } from '@/components/editor/Requirements'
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
  const { id, job, picker } = useJob()
  return (
    <div className="mx-auto max-w-screen-2xl space-y-4 pb-20 md:pb-6">
      <div className="flex flex-wrap items-center justify-between gap-2 pt-4">
        <h1 className="text-xl font-semibold">{m.nav__forms()}</h1>
        {picker()}
      </div>
      <QuestionCatalog />
      {job && <JobForms key={id} jobId={id} company={job.company} title={job.title} />}
    </div>
  )
}

function questionRowId(row: QuestionRow) {
  return row.jobId + ':' + row.fieldId
}

function QuestionCatalog() {
  const { data, isPending, isError, isFetching, refetch } = useQuery({
    queryKey: ['submission-questions'],
    queryFn: readQuestions,
    retry: false,
  })
  const [picked, setPicked] = useState('')
  const detail = useRef<HTMLDivElement>(null)
  const selected = data?.records.find((row) => questionRowId(row) === picked)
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
          <a
            className="text-primary underline-offset-2 hover:underline"
            href={'/app/letters?jobId=' + encodeURIComponent(row.jobId)}
          >
            {asI18n(row.title)}
          </a>
        ),
      },
      { id: 'company', accessorFn: (row) => row.company, header: m.forms__tableCompany() },
      { id: 'jobId', accessorFn: (row) => row.jobId, header: m.run__jobId() },
      {
        id: 'question',
        accessorFn: (row) => row.question,
        header: m.forms__question(),
        cell: ({ row }) => (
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
    [],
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

function JobForms({ jobId, company, title }: { jobId: string; company: string; title: string }) {
  const query = useQuery({
    queryKey: ['submission-forms', jobId],
    queryFn: () => readForms(jobId),
    retry: false,
  })
  const [picked, setPicked] = useState('')
  const forms = query.data?.forms ?? []
  const current = forms.find((form) => form.formId === picked) ?? forms[0]

  return (
    <>
      {query.isPending && <p role="status">{m.job__loading()}</p>}
      {query.isError && (
        <CapturePrompt
          key={jobId}
          jobId={jobId}
          company={company}
          title={title}
          unavailable
          retry={() => {
            void query.refetch()
          }}
        />
      )}
      {query.isSuccess &&
        (!current ? (
          <CapturePrompt
            key={jobId}
            jobId={jobId}
            company={company}
            title={title}
            retry={() => {
              void query.refetch()
            }}
          />
        ) : (
          <>
            <div className="flex flex-wrap items-center gap-2">
              <Label htmlFor="form-revision">{m.forms__snapshot()}</Label>
              <NativeSelect
                id="form-revision"
                value={current.formId}
                onChange={(event) => setPicked(event.currentTarget.value)}
              >
                {forms.map((form) => (
                  <option key={form.formId} value={form.formId}>
                    {m.forms__snapshotLabel({
                      date: capturedDate(form.capturedAt),
                      count: form.fieldCount,
                    })}
                  </option>
                ))}
              </NativeSelect>
              <Button
                className="ms-auto"
                size="sm"
                variant="outline"
                disabled={query.isFetching}
                onClick={() => {
                  void query.refetch()
                }}
              >
                {m.run__refresh()}
              </Button>
            </div>
            <FormReview key={current.formId} jobId={jobId} formId={current.formId} />
          </>
        ))}
    </>
  )
}

function CapturePrompt({
  jobId,
  company,
  title,
  unavailable = false,
  retry,
}: {
  jobId: string
  company: string
  title: string
  unavailable?: boolean
  retry: () => void
}) {
  const prompt = m.forms__prompt({ title, company, id: jobId })
  const [copied, setCopied] = useState(false)
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(prompt)
      setCopied(true)
    } catch {
      setCopied(false)
    }
  }
  return (
    <Card>
      <CardHeader>
        <CardTitle>{unavailable ? m.forms__unavailable() : m.forms__noSnapshot()}</CardTitle>
        <CardDescription>{m.forms__codexHelp()}</CardDescription>
      </CardHeader>
      <CardContent layout="stack">
        <Label htmlFor="capture-form-prompt">{m.forms__promptLabel()}</Label>
        <Textarea id="capture-form-prompt" readOnly value={prompt} rows={6} />
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            onClick={() => {
              void copy()
            }}
          >
            <Copy aria-hidden="true" />
            {copied ? m.forms__copied() : m.forms__copy()}
          </Button>
          <Button type="button" variant="outline" onClick={retry}>
            {m.run__refresh()}
          </Button>
        </div>
      </CardContent>
    </Card>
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
                <option key={item.fieldId} value={item.fieldId}>
                  {item.required
                    ? m.forms__requiredLabel({ label: item.label })
                    : asI18n(item.label)}
                </option>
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
          <option value="job">{m.forms__scopeJob()}</option>
          {reusable && <option value="global">{m.forms__scopeGlobal()}</option>}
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
        <details className="rounded-md border p-3">
          <summary className="cursor-pointer text-sm font-medium">{m.forms__history()}</summary>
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
        </details>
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
        client.invalidateQueries({ queryKey: ['submission-form', jobId, formId] }),
        client.invalidateQueries({ queryKey: ['approved-form-evidence'] }),
        client.invalidateQueries({ queryKey: ['submission-questions'] }),
      ])
    },
  })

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
              <option value="">{m.forms__chooseOption()}</option>
              {field.options.map((option) => (
                <option key={option} value={option}>
                  {asI18n(option)}
                </option>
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
