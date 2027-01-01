import { useId, useState } from 'react'
import { Input } from '@project/blocks/ui/input'
import { Label } from '@project/blocks/ui/label'
import { NativeSelect, NativeSelectOption } from '@project/blocks/ui/native-select'
import { SaveState } from '@/components/settings/SaveState'
import { m } from '@/i18n/messages'
import { alike, useAutosave, useTyped } from '@/lib/autosave'
import { desktop } from '@/lib/desktop'
import { trackerKey, type Job, type TrackerData } from '@/lib/tracker'

const kinds = ['company', 'named', 'unnamed'] as const
type Choice = { hires: (typeof kinds)[number]; client: string }

/** Who a job is with that its company only posted, in few words. */
export const forClient = ({ client, named }: NonNullable<Job['postedFor']>) =>
  named && client
    ? m.co__forClient({ client })
    : client
      ? m.co__forUnnamed({ client })
      : m.co__forUnknown()

const read = () => desktop.post('/editor/tracker', {})
const choiceOf = (job?: Job): Choice => ({
  hires: !job?.postedFor ? 'company' : job.postedFor.named ? 'named' : 'unnamed',
  client: job?.postedFor?.client ?? '',
})

/** Whether the company on a posting hires for itself, with what says so, for the person to correct. */
export function WhoHires({ job, view }: { job: Job; view: TrackerData }) {
  const id = useId()
  const jobId = job.id
  const { now, change, ...saving } = useAutosave<Choice, TrackerData>({
    name: 'who-hires:' + jobId,
    queryKey: trackerKey,
    view,
    read,
    saved: (of) => choiceOf(of.jobs.find((each) => each.id === jobId)),
    // One choice: its two parts belong together.
    merge: (base, mine, theirs) => (alike(base, mine) ? theirs : mine),
    send: async ({ hires, client }) => {
      await desktop.post('/editor/who-hires', { jobId, hires, client: client || undefined })
      return read()
    },
  })
  // A client with a name is only saved with that name.
  const [naming, setNaming] = useState(false)
  const hires = naming ? 'named' : (now?.hires ?? 'company')
  const typed = useTyped<'client'>('who-hires-text:' + jobId, (_field, text) => {
    const client = text.trim()
    if (hires === 'company') return undefined
    if (hires === 'named' && !client) return m.co__nameClient()
    setNaming(false)
    change(() => ({ hires, client }))
    return undefined
  })
  const { company, postedFor } = job
  const problem = typed.problems.client
  const labels = {
    company: m.co__hiresItself({ company }),
    named: m.co__hiresNamed(),
    unnamed: m.co__hiresUnnamed(),
  }
  return (
    <section aria-label={m.co__whoHires()} className="space-y-3">
      {postedFor && (
        <div className="space-y-1">
          <p className="text-sm font-medium">
            {m.co__onlyPosted({ company, client: forClient(postedFor) })}
          </p>
          <p className="text-xs leading-5 text-muted-foreground">
            {postedFor.byPerson
              ? m.co__youSaid()
              : postedFor.quote && m.co__said_posting({ quote: postedFor.quote })}
          </p>
        </div>
      )}
      <div className="space-y-1.5">
        <Label htmlFor={id}>{m.co__whoHires()}</Label>
        <NativeSelect
          id={id}
          value={hires}
          onChange={(event) => {
            const next = kinds.find((kind) => kind === event.target.value) ?? 'company'
            setNaming(next === 'named')
            if (next !== 'named') change(() => ({ hires: next, client: '' }))
          }}
        >
          {kinds.map((kind) => (
            <NativeSelectOption key={kind} value={kind}>
              {labels[kind]}
            </NativeSelectOption>
          ))}
        </NativeSelect>
      </div>
      {hires !== 'company' && (
        <div className="space-y-1.5">
          <Label htmlFor={id + 'client'}>
            {hires === 'named' ? m.co__clientName() : m.co__clientWords()}
          </Label>
          <Input
            id={id + 'client'}
            maxLength={120}
            value={typed.text('client', now?.client ?? '')}
            aria-invalid={!!problem}
            aria-describedby={problem ? id + 'problem' : undefined}
            onChange={(event) => typed.type('client', event.target.value)}
            onBlur={() => typed.leave('client')}
          />
          {problem && (
            <p id={id + 'problem'} role="alert" className="text-xs text-destructive">
              {problem}
            </p>
          )}
        </div>
      )}
      {(saving.pending || saving.error || saving.undo) && <SaveState {...saving} saved />}
    </section>
  )
}
