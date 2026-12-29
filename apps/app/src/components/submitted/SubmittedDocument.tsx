import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { LockKeyhole } from 'lucide-react'
import { Button } from '@project/blocks/ui/button'
import { NativeSelect, NativeSelectOption } from '@project/blocks/ui/native-select'
import { AttributionProvider, useAttribution } from '@/components/editor/Attribution'
import { Comparison, DocumentPane, PostingPane } from '@/components/editor/Comparison'
import { Paper } from '@/components/editor/Paper'
import {
  assessed,
  CoveragePanel,
  toRequirements,
  useArchive,
  type Requirement,
} from '@/components/editor/Requirements'
import { evidenceFor } from '@/components/editor/Attribution'
import { asI18n, m } from '@/i18n/messages'
import { desktop } from '@/lib/desktop'
import { usePaneOpen, usePaneScroll } from '@/lib/pane'
import { localTime } from '@/lib/provider'
import type { Job } from '@/lib/tracker'
import type { Submission } from './submission'
import { LetterSources } from './LetterSources'
import { SavedComments } from './SavedComments'

const ignore = () => {}

/** A résumé or letter that was sent: the editor's layout, with nothing to change. */
export function SubmittedDocument({
  job,
  document,
  data,
}: {
  job: Job
  document: 'resume' | 'letter'
  data: Submission
}) {
  const { assessments } = data.review
  const kind = document === 'letter' ? 'letter' : data.region
  return (
    <AttributionProvider jobId={job.id} step={document} saved={{ [kind]: assessments[document] }}>
      <Submitted job={job} document={document} data={data} />
    </AttributionProvider>
  )
}

function Submitted({
  job,
  document,
  data,
}: {
  job: Job
  document: 'resume' | 'letter'
  data: Submission
}) {
  const { review, frozen, region } = data
  const kind = document === 'letter' ? 'letter' : region
  const shown = data.documents[document]
  const { paneKey, select } = useAttribution()
  const archive = useArchive(job.id)
  const [open, toggle] = usePaneOpen(paneKey + ':submitted:requirements', true)
  const [version, choose] = useState('')
  const [laidOut, setText] = useState('')
  const text = document === 'letter' ? shown.content : laidOut
  const { review: assessment, citations } = review.assessments[document]
  // Without the list itself, what was assessed still names the requirements.
  const items: Requirement[] = review.requirements?.requirements.length
    ? toRequirements(review.requirements.requirements)
    : (assessment?.criteria ?? []).map(({ text, quote, group }, i) => ({
        ...{ id: String(i), text, quote, group, number: i + 1, nodes: [] },
      }))
  const rows = assessed(items, assessment, text).map((row) => ({
    ...row,
    citations: evidenceFor(row, citations, text),
  }))
  const moved = !!text && rows.some((row) => row.refs.some((ref) => ref.start < 0))
  const versions = data.versions[document]
  const title = document === 'letter' ? m.job__letter() : m.nav__home()
  return (
    <Comparison
      single
      showingPosting
      busy={false}
      mode="both"
      onMode={ignore}
      onSwap={ignore}
      actions={
        <p className="flex items-center gap-2 text-sm font-medium">
          <LockKeyhole className="size-4" aria-hidden="true" />
          {job.applied ? m.flow__locked({ date: job.applied }) : m.flow__applied()}
        </p>
      }
      coverage={
        <CoveragePanel
          kind={kind}
          rows={rows}
          fromSheet={!!rows.length}
          extraction={
            rows.length ? { phase: 'done' } : { phase: 'empty', detail: m.sent__noRequirements() }
          }
          review={open}
          toggle={() => toggle(!open)}
          controls={
            moved && (
              <span role="status" className="text-xs text-muted-foreground">
                {m.sent__moved()}
              </span>
            )
          }
        >
          {!frozen && (
            <p role="status" className="order-last basis-full text-xs text-muted-foreground">
              {m.sent__notFrozen()}
            </p>
          )}
        </CoveragePanel>
      }
    >
      <PostingPane archive={archive} />
      <DocumentPane
        // An earlier text was not what these requirements were checked against.
        kind={version ? undefined : kind}
        text={text}
        toolbar={
          <>
            <h2 className="text-sm font-semibold">{title}</h2>
            <NativeSelect
              size="sm"
              className="field-sizing-content"
              aria-label={m.sent__version()}
              value={version}
              onChange={(event) => {
                select()
                choose(event.currentTarget.value)
              }}
            >
              <NativeSelectOption value="">
                {shown.sent ? m.sent__asSent() : m.sent__savedNow()}
              </NativeSelectOption>
              {versions.map(({ id, atMs }) => (
                <NativeSelectOption key={id} value={id}>
                  {m.sent__until({ date: localTime(atMs) })}
                </NativeSelectOption>
              ))}
            </NativeSelect>
            <span role="status" className="text-xs text-muted-foreground">
              {version
                ? m.sent__earlier()
                : versions.length
                  ? m.sent__grouped()
                  : m.sent__noVersions()}
            </span>
          </>
        }
      >
        <div className="resume-changes absolute inset-0 grid">
          <div className="relative min-h-0 min-w-0 overflow-hidden">
            {version ? (
              <Earlier key={version} about={{ jobId: job.id, document, region, id: version }} />
            ) : (
              <Content
                document={document}
                content={shown.content}
                note={shown.sent ? undefined : m.sent__noCopy()}
                onText={setText}
              />
            )}
          </div>
          <aside className="min-h-0 min-w-0 space-y-6 overflow-auto border-t p-4 text-sm @2xl:border-s @2xl:border-t-0">
            <SavedComments comments={review.comments[document]} requirements={items} />
            {document === 'letter' && <LetterSources from={review.letterFrom} />}
          </aside>
        </div>
      </DocumentPane>
    </Comparison>
  )
}

function Content({
  document,
  content,
  note,
  onText,
}: {
  document: 'resume' | 'letter'
  content: string
  note?: ReturnType<typeof m.sent__noCopy>
  onText?: (text: string) => void
}) {
  const { paneKey } = useAttribution()
  const scroll = usePaneScroll(paneKey + ':submitted')
  if (!content) return <p className="p-6 text-sm text-muted-foreground">{m.sent__noText()}</p>
  return (
    <div className="absolute inset-0 flex flex-col">
      {note && (
        <p role="status" className="border-b px-4 py-2 text-xs text-muted-foreground">
          {note}
        </p>
      )}
      {document === 'letter' ? (
        <div ref={scroll} data-letter-scroll className="min-h-0 flex-1 overflow-auto p-6 xl:p-10">
          <div
            data-letter-body
            className="max-w-prose whitespace-pre-wrap text-base leading-relaxed"
          >
            {asI18n(content)}
          </div>
        </div>
      ) : (
        <div className="relative min-h-0 flex-1 overflow-hidden">
          <Paper
            html={content}
            bind={scroll}
            title={m.nav__home()}
            onFit={(_, page) => onText?.(page.innerText)}
          />
        </div>
      )}
    </div>
  )
}

type Version = Parameters<typeof readVersion>[0]
const readVersion = (about: {
  jobId: string
  document: 'resume' | 'letter'
  region: 'us' | 'eu'
  id: string
}) => desktop.post('/editor/submission/version', about)

function Earlier({ about }: { about: Version }) {
  const query = useQuery({
    queryKey: ['submission-version', about],
    queryFn: () => readVersion(about),
    staleTime: Infinity,
  })
  if (query.isError) return <Button onClick={() => void query.refetch()}>{m.job__retry()}</Button>
  if (!query.data) return <p className="p-6 text-sm">{m.job__loading()}</p>
  return <Content document={about.document} content={query.data.content} />
}
