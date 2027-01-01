import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate, useSearch } from '@tanstack/react-router'
import { useQueryClient } from '@tanstack/react-query'
import { ArrowLeft, FileDown, ListTree } from 'lucide-react'
import { Button } from '@project/blocks/ui/button'
import { NativeSelect, NativeSelectOption } from '@project/blocks/ui/native-select'
import { CompanyLink } from '@/components/CompanySheet'
import { AttributionProvider, useAttribution } from '@/components/editor/Attribution'
import {
  Comparison,
  PostingPane,
  visibleSides,
  type ComparisonMode,
} from '@/components/editor/Comparison'
import { DocumentEditor, useSavedDocument } from '@/components/editor/DocumentEditor'
import { useExtraction } from '@/components/editor/Extraction'
import { LetterOutline, useLetterOutline } from '@/components/editor/LetterOutline'
import { DocumentChecklist, useRequirements } from '@/components/editor/Requirements'
import { ReviewLinks, type ReviewState } from '@/components/editor/ResumeChanges'
import { m } from '@/i18n/messages'
import { opposite, placed, postingSide, withDocument } from '@/lib/comparison'
import { desktop, usePendingEdit } from '@/lib/desktop'
import { onlyPaper, useOnboarding } from '@/lib/onboarding'
import { usePaneScroll } from '@/lib/pane'
import { usePostingView } from '@/lib/views'
import { whatFailed } from '@/lib/preview'
import { useDocumentBusy, useJob } from '@/lib/tracker'
import type { PlateSnapshot } from '@/plate/PlateWorkspace'
import { letterSuggestions } from '@/plate/suggestion'

type Region = 'EU' | 'US'

export function Letters() {
  const { id, job } = useJob()
  if (job?.cover !== 'allowed')
    return (
      <p role="status" className="mx-auto max-w-2xl p-8 text-muted-foreground">
        {job?.cover === 'unknown' ? m.flow__unknown() : m.flow__skip()}
      </p>
    )
  return (
    <AttributionProvider step="letter" key={id} jobId={id}>
      <Letter id={id} initial={job.region} />
    </AttributionProvider>
  )
}

function Letter({ id, initial }: { id: string; initial: string }) {
  const navigate = useNavigate()
  const client = useQueryClient()
  const { job } = useJob()
  const checked = job?.completed.includes('letter')
  const { paneKey, select } = useAttribution()
  const { view, keep } = usePostingView('letter')
  const linked = useSearch({ from: '/app/letters', select: (s) => !!s.focus })
  const [chosen, set] = useState<ReturnType<typeof placed<'letter'>>>()
  const pair = chosen ?? placed('letter', linked ? withDocument(view) : view)
  const arrange = (next: typeof pair) => {
    keep(next, pair)
    set(next)
  }
  const { mode } = pair
  const setMode = (mode: ComparisonMode) => arrange({ ...pair, mode })
  const postingAt = postingSide(pair)!
  const panes = visibleSides(mode)
  const requirements = useRequirements(id)
  const { archive, items, fromSheet } = requirements
  const extraction = useExtraction(id, requirements)
  const [region, choose] = useState(initial as Region | '')
  const saved = useSavedDocument(
    ['letter', id, region],
    () => desktop.post('/editor/editCoverLetter', { action: 'open', id, region: region as Region }),
    ({ generated }) => generated?.run,
    !!region,
  )
  const { data: draft, busy, conflict } = saved
  const text = draft?.text ?? ''
  const generated = draft?.generated
  const only = onlyPaper(useOnboarding().data?.resume)?.toUpperCase()
  const regions = (['EU', 'US'] as const).filter(
    (each) => !only || each === only || each === (draft?.region ?? region),
  )
  const [nextRegion, changeRegion] = useState<Region>()
  const outline = useLetterOutline(id, nextRegion ?? draft?.region, draft?.version)
  const [outlined, showOutline] = useState(false)
  const [review, setReview] = useState<ReviewState>()
  const scroll = usePaneScroll(paneKey + ':letter')
  const [exporting, setExporting] = useState(false)
  const [failure, fail] = useState('')
  const [exported, setExported] = useState('')
  const download = useRef<HTMLAnchorElement>(null)
  const { running } = outline.generation
  const disabled = busy || exporting || !!conflict
  usePendingEdit(exporting || !!conflict)
  useDocumentBusy(disabled || running || !text.trim())
  useEffect(() => {
    if (checked && draft?.version) void client.invalidateQueries({ queryKey: ['tracker'] })
  }, [checked, draft?.version, client])
  const changes = useMemo(
    () => (generated?.open ? letterSuggestions(text, generated) : []),
    [generated, text],
  )
  async function commit({ fields, pending }: PlateSnapshot) {
    if (!draft) return
    const own = pending.some((each) => each.startsWith('letter:'))
    if (fields.letter === text && own === !!generated?.open) return
    await saved.save(
      () =>
        desktop.post('/editor/editCoverLetter', {
          ...{ action: 'save', id, region: draft.region, version: draft.version },
          ...{ text: fields.letter, run: generated?.run, open: own },
        }),
      (fresh) => fresh.text === fields.letter,
    )
  }
  async function exportLetter() {
    if (!draft) return
    setExporting(true)
    fail('')
    try {
      const { version } = draft
      const pdf = await desktop.post('/editor/printCoverLetter', { action: 'export', id, version })
      const a = download.current
      if (!a) return
      a.href = 'data:application/pdf;base64,' + pdf.base64
      a.download = draft.contact.name.replace(/\s+/g, '-') + '-Cover-Letter.pdf'
      a.click()
      setExported(version)
    } catch (error) {
      fail(whatFailed(error, m.job__failure()))
    } finally {
      setExporting(false)
    }
  }
  const hideOutline = useCallback(() => showOutline(false), [])
  const next = nextRegion ?? draft?.region ?? region
  return (
    <ReviewLinks.Provider value={review}>
      <div hidden>
        <Button asChild>
          <a ref={download}>{m.job__export()}</a>
        </Button>
      </div>
      <Comparison
        busy={disabled}
        showingPosting={panes.includes(postingAt)}
        togglePosting={() => setMode(panes.includes(postingAt) ? opposite(postingAt) : 'both')}
        mode={mode}
        onMode={setMode}
        onSwap={() => arrange({ ...pair, left: pair.right, right: pair.left })}
        actions={
          <>
            <Button
              size="sm"
              variant="outline"
              disabled={disabled}
              onClick={() => void navigate({ to: '/app/forms', search: { jobId: id } })}
            >
              <ArrowLeft />
              {m.flow__backToForm()}
            </Button>
            <NativeSelect
              size="sm"
              value={next}
              title={m.outline__region()}
              disabled={disabled || outline.busy}
              aria-label={m.job__region()}
              onChange={(event) =>
                (draft ? changeRegion : choose)(event.currentTarget.value as Region)
              }
            >
              {!next && (
                <NativeSelectOption disabled value="">
                  {m.job__select()}
                </NativeSelectOption>
              )}
              {regions.map((value) => (
                <NativeSelectOption key={value} value={value}>
                  {value}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          </>
        }
        coverage={(posting) => (
          <DocumentChecklist
            region="letter"
            jobId={id}
            busy={disabled}
            items={items}
            text={text}
            revision={draft?.version}
            fromSheet={fromSheet}
            extraction={extraction}
            posting={posting}
            notes={
              <>
                {draft?.stale && (
                  <p className="w-full text-xs text-muted-foreground" role="status">
                    {m.job__stale()}
                  </p>
                )}
                {failure && (
                  <p role="alert" className="w-full text-sm text-destructive">
                    {failure}
                  </p>
                )}
              </>
            }
          />
        )}
      >
        {panes.map((side) =>
          side === postingAt ? (
            <PostingPane key="posting" archive={archive} />
          ) : (
            <DocumentEditor
              key="letter"
              kind="letter"
              mine
              text={text}
              saved={saved}
              generation={{ plan: outline.query, state: outline.generation }}
              blocked={
                exporting ||
                outline.busy ||
                outline.scope === 'default' ||
                !items.length ||
                outline.query.isFetching
              }
              done={!!exported && exported === draft?.version && m.job__prepared()}
              onEditor={hideOutline}
              cover={outlined && <LetterOutline state={outline} />}
              editor={
                draft && {
                  ...{ jobId: id, region: draft.region === 'EU' ? 'eu' : 'us' },
                  ...{ run: generated?.run ?? 'letter', requirements: items, commit },
                  ...{ fields: { letter: text }, changes },
                  onSelect: (ids) => setReview({ kind: 'letter', ids }),
                  pdf: text.trim()
                    ? {
                        version: draft.version,
                        print: () =>
                          desktop.post('/editor/printCoverLetter', {
                            ...{ action: 'preview', id, version: draft.version },
                          }),
                      }
                    : undefined,
                }
              }
              tools={
                <>
                  <Button
                    size="sm"
                    variant="outline"
                    aria-pressed={outlined}
                    onClick={() => {
                      select()
                      showOutline(!outlined)
                    }}
                  >
                    <ListTree />
                    {m.job__outline()}
                  </Button>
                  <Button
                    size="sm"
                    disabled={disabled || draft?.stale || !text.trim()}
                    onClick={() => void exportLetter()}
                  >
                    <FileDown />
                    {m.job__export()}
                  </Button>
                  <span className="text-xs text-muted-foreground">
                    {m.job__count({ count: text.match(/\S+/g)?.length ?? 0 })}
                  </span>
                </>
              }
            >
              <div
                ref={scroll}
                data-letter-scroll
                className="absolute inset-0 space-y-5 overflow-auto p-6 xl:p-10"
              >
                {!region && <p>{m.job__choose()}</p>}
                {draft && (
                  <>
                    <header className="space-y-3 border-b pb-3 text-sm">
                      <h3 className="text-xl font-semibold">{draft.contact.name}</h3>
                      <p className="text-muted-foreground">
                        {[draft.contact.email, draft.contact.phone, draft.contact.website]
                          .filter(Boolean)
                          .join(' · ')}
                      </p>
                      <p>
                        {draft.date} <CompanyLink jobId={id} name={draft.company} /> · {draft.title}
                      </p>
                    </header>
                    <div data-letter-body className="whitespace-pre-wrap text-base leading-relaxed">
                      {text}
                    </div>
                    <p className="text-xs text-muted-foreground">
                      {draft.checked
                        ? m.job__profile({ region: draft.region, date: draft.checked })
                        : m.job__profileOwn({ region: draft.region })}
                    </p>
                  </>
                )}
              </div>
            </DocumentEditor>
          ),
        )}
      </Comparison>
    </ReviewLinks.Provider>
  )
}
