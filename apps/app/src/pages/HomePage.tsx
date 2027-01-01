import { Link, useNavigate, useSearch } from '@tanstack/react-router'
import type { PlateSnapshot } from '@/plate/PlateWorkspace'
import { resumeSuggestions } from '@/plate/suggestion'
import { SuggestionSummary } from '@/plate/SuggestionPanel'
import { decisionsOf } from '@/plate/decisions'
import { ReviewLinks, type ReviewState } from '@/components/editor/ResumeChanges'
import { GitBranch, Settings } from 'lucide-react'
import { Popover, PopoverContent, PopoverTrigger } from '@project/blocks/ui/popover'
import { DocumentEditor, useSavedDocument } from '@/components/editor/DocumentEditor'
import { useResumeGeneration } from '@/components/editor/Generation'
import {
  openingPair,
  opposite,
  placed,
  postingSide,
  withDocument,
  withPosting,
} from '@/lib/comparison'
import { readPane, usePaneScroll, writePane } from '@/lib/pane'
import { usePostingView } from '@/lib/views'
import {
  AttributionProvider,
  useAttribution,
  type DocumentKind,
} from '@/components/editor/Attribution'
import { useDocumentBusy, useJob } from '@/lib/tracker'
import { Hint } from '@/components/Hint'
import { Paper } from '@/components/editor/Paper'
import { Comparison, PostingPane, visibleSides } from '@/components/editor/Comparison'
import { useRequirements, DocumentChecklist } from '@/components/editor/Requirements'
import { useExtraction } from '@/components/editor/Extraction'
import { type ReactNode, useContext, useMemo, useEffect, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Button } from '@project/blocks/ui/button'
import { NativeSelect, NativeSelectOption } from '@project/blocks/ui/native-select'
import { asI18n, m } from '@/i18n/messages'
import { onlyPaper, useOnboarding } from '@/lib/onboarding'
import { misfit, printedPages } from '@/lib/pages'
import { desktop, usePendingEdit } from '@/lib/desktop'
import { postingMissing } from '@/lib/preview'

const getPair = (jobId?: string) => desktop.post('/editor/getComparison', { jobId })
type SavedComparison = Awaited<ReturnType<typeof getPair>>
type Pair = Omit<SavedComparison, 'branches' | 'enterprise' | 'forks'>
type Region = 'eu' | 'us'
export function HomePage() {
  const { id, job } = useJob()
  const chosen = useSearch({ from: '/app/resume', select: (s) => s.fork })
  const fork = id ? undefined : chosen
  const name = job?.company.trim() ?? ''
  const company = /^[A-Z]{7,}$/.test(name) ? name.charAt(0) + name.slice(1).toLowerCase() : name
  return (
    <AttributionProvider step="resume" key={id} jobId={id}>
      <Editor id={id} fork={fork} company={company} />
    </AttributionProvider>
  )
}
function Editor({ id, fork, company }: { id: string; fork?: string; company: string }) {
  const nav = useNavigate()
  const attribution = useAttribution()
  const jobId = id || undefined
  const client = useQueryClient()
  const requirements = useRequirements(id)
  const { archive, items, fromSheet } = requirements
  const extraction = useExtraction(id, requirements)
  const { view, keep } = usePostingView('resume')
  // That the person compares two résumés of this job is the job's own, unlike how they see it.
  const comparedKey = attribution.paneKey + ':compared'
  const [texts, setTexts] = useState<Record<string, { text: string; revision: string }>>({})
  const queryKey = ['comparison', id]
  const { data, error, refetch, isFetching } = useQuery({
    queryKey,
    queryFn: () => getPair(jobId),
    refetchOnWindowFocus: false,
  })
  const only = onlyPaper(useOnboarding().data?.resume)
  const requested = useSearch({ from: '/app/resume', select: (s) => s.review })
  const linked = useSearch({ from: '/app/resume', select: (s) => !!s.focus })
  const [review, setReview] = useState<ReviewState | undefined>(() =>
    requested && id ? { kind: requested, ids: [] } : undefined,
  )
  const [selection, set] = useState<Pair>()
  const [previewPosting, setPreviewPosting] = useState(false)
  const savedPair: Pair | undefined =
    selection ??
    (requested && id
      ? placed<Pair['left']>(requested, withDocument(view))
      : data &&
        (id
          ? openingPair<Pair>(data, linked ? withDocument(view) : view, !!readPane(comparedKey))
          : data))
  // A résumé for a kind of role is shown alone, like the only main one.
  const branch = data?.forks.find((each) => each.id === fork)
  const pair: Pair | undefined = branch
    ? { left: branch.region, right: branch.region === 'us' ? 'eu' : 'us', mode: 'left' }
    : savedPair && (previewPosting ? withPosting(savedPair) : savedPair)
  const mainTitle = (r: Region) =>
    only ? m.setup__resume() : r === 'us' ? m.job__us() : m.job__eu()
  const options = new Map<Pair['left'], string>()
  if (id) options.set('posting', m.job__description())
  for (const r of ['us', 'eu'] as const) {
    if (only && r !== only && !data?.branches.includes(r)) continue
    const title = mainTitle(r)
    if (data?.branches.includes(r)) {
      options.set((r + '-main') as Pair['left'], title)
      options.set(r, m.job__branch({ region: r.toUpperCase(), company }))
    } else options.set(r, title)
  }
  if (data?.enterprise) options.set('eu-enterprise', m.job__enterprise())
  function markBranch(r: Region) {
    client.setQueryData<SavedComparison>(queryKey, (prev) =>
      !prev || prev.branches.includes(r) ? prev : { ...prev, branches: [...prev.branches, r] },
    )
  }
  const [failed, setFailed] = useState(false)
  const [pending, setPending] = useState(false)
  const [dirty, setDirty] = useState({ us: false, eu: false, 'eu-enterprise': false })
  const busy = Object.values(dirty).some(Boolean) || pending
  useDocumentBusy(busy || !pair || !data)
  usePendingEdit(busy)
  if (!pair || !data)
    return error ? (
      <div role="alert" className="flex flex-wrap items-center gap-2 py-5 text-sm">
        {postingMissing(error) && m.job__postingMissing()}
        <Button onClick={() => void refetch()}>{m.job__retry()}</Button>
      </div>
    ) : (
      m.job__loading()
    )
  if (fork && !branch)
    // One made a moment ago is in the next answer.
    return isFetching ? (
      m.job__loading()
    ) : (
      <div role="alert" className="flex flex-wrap items-center gap-2 py-5 text-sm">
        {m.branches__gone()}
        <Button asChild size="inline" variant="link">
          <Link to="/app/resume" search={{ jobId: 'main' }}>
            {m.job__masters()}
          </Link>
        </Button>
      </div>
    )
  function select(next: Pair) {
    const view = { left: next.left, right: next.right, mode: next.mode }
    if (id && pair) {
      keep(next, pair)
      writePane(comparedKey, postingSide(next) ? '' : 'yes')
    }
    setReview(undefined)
    setPreviewPosting(false)
    set(view)
    setPending(true)
    setFailed(false)
    void desktop
      .post('/editor/saveComparison', { jobId, view })
      .then((saved) =>
        client.setQueryData<SavedComparison>(queryKey, (prev) => prev && { ...prev, ...saved }),
      )
      .catch(() => setFailed(true))
      .finally(() => setPending(false))
  }
  const swap = () => select({ ...pair, left: pair.right, right: pair.left })
  const sides = visibleSides(pair.mode)
  const posting = postingSide(pair)
  const showingPosting = !!posting && sides.includes(posting)
  const togglePosting = () => {
    // A comparison of two résumés stays saved while the posting covers one of them.
    if (previewPosting || !posting) setPreviewPosting(!previewPosting)
    else select({ ...pair, mode: showingPosting ? opposite(posting) : 'both' })
  }
  const shown = sides.map((side) => pair[side]).filter((key) => key !== 'posting')
  // The requirements stay in view beside the posting alone.
  const drafts = shown.length ? shown : [pair.left, pair.right].filter((key) => key !== 'posting')
  return (
    <ReviewLinks.Provider value={review}>
      <Comparison
        showingPosting={showingPosting}
        togglePosting={id ? togglePosting : undefined}
        busy={busy}
        mode={pair.mode}
        single={!!branch || (!id && !!only)}
        actions={failed && <span role="alert">{m.job__failure()}</span>}
        onSwap={swap}
        onMode={(mode) => select({ ...pair, mode })}
        coverage={(posting) =>
          !id ? (
            <div className="me-auto flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
              {data.forks.length > 0 && (
                <NativeSelect
                  className="field-sizing-content"
                  size="sm"
                  aria-label={m.branches__open()}
                  value={fork ?? ''}
                  disabled={busy}
                  onChange={(event) =>
                    void nav({
                      to: '/app/resume',
                      search: { jobId: 'main', fork: event.currentTarget.value || undefined },
                    })
                  }
                >
                  <NativeSelectOption value="">{m.branches__mains()}</NativeSelectOption>
                  {data.forks.map(({ id, name }) => (
                    <NativeSelectOption key={id} value={id}>
                      {asI18n(name)}
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
              )}
              {branch ? m.branches__edit() : m.job__masterEdit()}
            </div>
          ) : (
            <>
              {drafts.length === 2 && (
                <div className="flex flex-wrap items-center gap-2">{posting}</div>
              )}
              <div
                className={
                  drafts.length === 2
                    ? 'grid min-h-0 min-w-0 basis-full gap-3 overflow-auto md:grid-cols-2 lg:has-[.requirement-review]:grid-cols-1'
                    : 'contents'
                }
              >
                {drafts.map((key) => (
                  <DocumentChecklist
                    key={key}
                    title={drafts.length === 2 ? options.get(key) : undefined}
                    region={key}
                    jobId={id}
                    busy={busy}
                    items={items}
                    text={texts[key]?.text ?? ''}
                    revision={texts[key]?.revision}
                    fromSheet={fromSheet}
                    extraction={extraction}
                    posting={drafts.length === 2 ? undefined : posting}
                  />
                ))}
              </div>
            </>
          )
        }
      >
        {sides.map((side) => {
          const key = pair[side]
          const region = key.startsWith('us') ? 'us' : 'eu'
          const draftKey = key === 'eu-enterprise' ? key : region
          const readOnly = key === 'eu-enterprise' ? !!id : key !== region
          const parents: string[] = branch
            ? branch.parents
            : key === 'eu-enterprise'
              ? [m.job__eu()]
              : key === region && data.branches.includes(region)
                ? region === 'eu' && data.enterprise
                  ? [m.job__eu(), m.job__enterprise()]
                  : [mainTitle(region)]
                : []
          const derived = m.job__derivedFrom({ names: parents.join(' › ') })
          const picker = (
            <>
              {!branch && (
                <NativeSelect
                  className="field-sizing-content max-w-48"
                  size="sm"
                  value={key}
                  disabled={busy}
                  aria-label={side === 'left' ? m.job__left() : m.job__right()}
                  onChange={(e) => {
                    attribution.select()
                    const selected = e.target.value as Pair['left']
                    if (selected === pair[side === 'left' ? 'right' : 'left']) swap()
                    else select({ ...pair, [side]: selected })
                  }}
                >
                  {Array.from(options).map(([key, title]) => (
                    <NativeSelectOption key={key} value={key}>
                      {title}
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
              )}
              {parents.length > 0 && (
                <Popover>
                  <Hint text={derived}>
                    <PopoverTrigger asChild>
                      <Button size="icon-sm" variant="ghost" aria-label={derived}>
                        <GitBranch />
                      </Button>
                    </PopoverTrigger>
                  </Hint>
                  <PopoverContent align="start" className="w-auto max-w-64">
                    <p className="text-sm">{derived}</p>
                  </PopoverContent>
                </Popover>
              )}
            </>
          )
          return key === 'posting' ? (
            <PostingPane key={key} picker={picker} archive={archive} />
          ) : (
            <Draft
              kind={key}
              setReview={setReview}
              items={items}
              text={texts[key]?.text}
              key={branch?.id ?? key}
              picker={picker}
              region={region}
              title={branch ? branch.name : options.get(key)!}
              jobId={readOnly ? undefined : jobId}
              fork={branch?.id}
              readOnly={readOnly}
              onBranch={() => markBranch(region)}
              onText={(text, revision) =>
                setTexts((prev) =>
                  prev[key]?.text === text && prev[key]?.revision === revision
                    ? prev
                    : { ...prev, [key]: { text, revision } },
                )
              }
              report={(value) => {
                if (!readOnly)
                  setDirty((old) => (old[draftKey] === value ? old : { ...old, [draftKey]: value }))
              }}
            />
          )
        })}
      </Comparison>
    </ReviewLinks.Provider>
  )
}

function Draft({
  setReview,
  items,
  kind,
  text,
  picker,
  region,
  title,
  jobId,
  fork,
  readOnly,
  onBranch,
  report,
  onText,
}: {
  kind: DocumentKind
  setReview: (state?: ReviewState) => void
  items: ReturnType<typeof useRequirements>['items']
  text?: string
  picker: ReactNode
  region: Region
  title: string
  jobId?: string
  fork?: string
  readOnly: boolean
  onBranch: () => void
  onText: (text: string, revision: string) => void
  report: (changed: boolean) => void
}) {
  const request = useMemo(
    () => ({ jobId, fork, region: kind === 'eu-enterprise' ? ('eu-enterprise' as const) : region }),
    [jobId, fork, kind, region],
  )
  const [problem, setProblem] = useState<ReturnType<typeof misfit>>(null)
  const [pages, setPages] = useState<number | null>(null)
  const wanted = useOnboarding().data?.resume?.maxPages
  const callbacks = useRef({ onBranch, report })
  useEffect(() => {
    callbacks.current = { onBranch, report }
  }, [onBranch, report])
  const saved = useSavedDocument(
    ['plate-resume', request],
    async () => {
      const fresh = await desktop.post('/editor/getResume', request)
      // An assistant can give the job its own copy while this page is open.
      if (fresh.branched) callbacks.current.onBranch()
      return fresh
    },
    // The template can change while the text, and so the version, stays the same.
    ({ html }) => html,
  )
  const { data, busy } = saved
  const { paneKey } = useAttribution()
  const linked = useContext(ReviewLinks)
  const generation = useResumeGeneration(
    readOnly ? '' : (jobId ?? ''),
    region === 'eu' ? 'EU' : 'US',
    data?.version ?? '',
  )
  const { locked, result } = generation.state
  const run = generation.plan.data?.runId ?? 'manual'
  const shaped = useQuery({
    queryKey: ['run-rules', run],
    queryFn: () => desktop.post('/editor/rules/run', { runId: run }),
    enabled: !!result && run !== 'manual',
  })
  const scroll = usePaneScroll(paneKey + ':' + kind)
  useEffect(() => report(busy), [busy, report])
  // A résumé that is taken off the page has nothing left to wait for.
  useEffect(() => () => callbacks.current.report(false), [])
  const changes = result?.eligible && result.document === 'resume' ? result.changes : []
  const { suggestions, outdated } = resumeSuggestions(
    changes,
    data?.fields ?? {},
    run,
    data?.resolved,
  )
  async function commit(snapshot: PlateSnapshot, prior: string[]) {
    if (!data) return
    const before = data.fields,
      after = snapshot.fields
    const decisions = decisionsOf(changes, prior, snapshot, run)
    const keys = new Set([...Object.keys(before), ...Object.keys(after)])
    const patch = Object.fromEntries(
      [...keys]
        .filter(
          (k) =>
            // Text without a place in the template never reached the editor, so it was not removed.
            (k in after || data.html.includes(`data-field="${k}"`)) &&
            ((before[k] ?? '') !== (after[k] ?? '') || decisions.some((d) => d.field === k)),
        )
        .map((k) => [k, [before[k] ?? '', after[k] ?? '']]),
    )
    if (!Object.keys(patch).length) return
    const next = await saved.save(
      () =>
        desktop
          .post('/editor/saveResume', {
            ...request,
            changes: patch,
            decisions,
            expectedVersion: data.version,
          })
          .then((answer) => {
            if (answer.conflicts.length) {
              saved.setConflict(data)
              throw Error()
            }
            return answer
          }),
      (fresh) =>
        Object.keys(patch).every((k) => (fresh.fields[k] ?? '') === (after[k] ?? '')) &&
        decisions.every((d) => (fresh.resolved?.[d.field] === run) !== d.reopen),
    )
    if (next.branched) callbacks.current.onBranch()
  }
  return (
    <DocumentEditor
      kind={kind}
      text={text}
      saved={saved}
      picker={picker}
      generation={jobId && !readOnly ? generation : undefined}
      blocked={generation.plan.data?.version !== data?.version}
      locked={locked}
      editor={
        readOnly || !data
          ? undefined
          : {
              ...{ jobId, fork, region: request.region, run, requirements: items },
              ...{ fields: data.fields, html: data.html, changes: suggestions, outdated, commit },
              shaped: shaped.data,
              pdf: {
                version: data.html,
                print: () =>
                  desktop.post('/editor/previewResumePdf', { ...request, fields: data.fields }),
              },
              onSelect: (ids) => setReview({ kind, ids }),
              summary: (show) =>
                result?.document === 'resume' && (
                  <SuggestionSummary
                    generation={generation}
                    proposal={result}
                    requirements={items}
                    fields={data.fields}
                    open={!!suggestions.length}
                    locked={locked || !!saved.conflict}
                    show={show}
                  />
                ),
            }
      }
      tools={
        <Hint text={m.rules__title()}>
          <Button asChild size="icon-sm" variant="ghost">
            <Link
              from="/app/resume"
              to="/app/rules"
              search={({ review }) => ({
                jobId: jobId ?? 'main',
                fork,
                review: linked && review,
              })}
              aria-label={m.rules__title()}
            >
              <Settings />
            </Link>
          </Button>
        </Hint>
      }
      notices={
        <>
          {problem && (
            <span role="status" className="text-sm text-destructive">
              {problem.kind === 'missing'
                ? m.job__notPrinted({ text: asI18n(problem.text) })
                : m.job__overflow({ text: asI18n(problem.text) })}
            </span>
          )}
          {!!wanted && !!pages && pages > wanted && (
            <span role="status" className="text-sm text-destructive">
              {m.resume__overPages({ pages, wanted })}
            </span>
          )}
        </>
      }
    >
      <Paper
        bind={scroll}
        title={asI18n(title)}
        html={data?.html}
        onFit={(doc, page) => {
          if (!data) return
          onText(page.innerText, data.version)
          setPages(printedPages(doc, data.html))
          setProblem(misfit(doc, data.fields))
        }}
      />
    </DocumentEditor>
  )
}
