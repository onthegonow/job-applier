import { useState } from 'react'
import { ExternalLink, Search } from 'lucide-react'
import { Button } from '@project/blocks/ui/button'
import { Input } from '@project/blocks/ui/input'
import { Label } from '@project/blocks/ui/label'
import { Textarea } from '@project/blocks/ui/textarea'
import { usePendingEdit } from '@/lib/desktop'
import { m, asI18n } from '@/i18n/messages'
import { useJob, useChange, type Job } from '@/lib/tracker'
import { CopyButton, RequestNotice } from '@/components/editor/BrowserRequest'
export function Outreach() {
  const { job } = useJob()
  return job ? <Lead key={job.id} job={job} /> : null
}
function Lead({ job }: { job: Job }) {
  const change = useChange()
  const [edit, set] = useState<Partial<Pick<Job, 'lead' | 'profile' | 'message'>>>({})
  const lead = edit.lead ?? job.lead
  const profile = edit.profile ?? job.profile
  const params = { title: job.title, company: job.company }
  const line =
    job.applied || job.status === 'Applied' ? m.flow__appliedLine(params) : m.flow__interest(params)
  const draft = [
    lead.trim() ? m.flow__hello({ name: lead.trim().split(/\s+/)[0] }) : m.flow__hi(),
    line,
    m.flow__ask(),
  ].join('\n\n')
  const message = edit.message ?? (job.message || draft)
  const dirty = Object.keys(edit).length > 0
  usePendingEdit(dirty)
  const pending = job.requests.find((r) => r.kind === 'lead')
  const valid =
    !profile || /^https:\/\/(?:[a-z]+\.)?linkedin\.com\/in\/[^/?#\s]+\/?(?:[?#].*)?$/i.test(profile)
  const url =
    'https://www.linkedin.com/search/results/people/?keywords=' +
    encodeURIComponent((lead || 'recruiter product') + ' ' + job.company)
  return (
    <div className="mx-auto grid max-w-6xl gap-5 py-5 md:grid-cols-2">
      <section className="space-y-4 rounded-xl border bg-background p-5">
        <h1 className="text-xl font-semibold">{m.flow__leadTitle()}</h1>
        <p className="text-sm text-muted-foreground">{m.flow__leadHint()}</p>
        <Label htmlFor="lead-name">{m.flow__contact()}</Label>
        <Input
          id="lead-name"
          value={lead}
          onChange={(e) => set({ ...edit, lead: e.target.value })}
        />
        <Label htmlFor="lead-profile">{m.flow__profile()}</Label>
        <Input
          id="lead-profile"
          type="url"
          value={profile}
          onChange={(e) => set({ ...edit, profile: e.target.value })}
        />
        {!valid && <p role="alert">{m.flow__linkError()}</p>}
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" size="sm" asChild>
            <a href={valid && profile ? profile : url} target="_blank" rel="noreferrer">
              <ExternalLink />
              {valid && profile ? m.flow__visit() : m.flow__search()}
            </a>
          </Button>
          {!pending && (
            <Button
              size="sm"
              disabled={change.isPending || dirty}
              onClick={() =>
                change.mutate({ jobId: job.id, version: job.version, request: 'lead' })
              }
            >
              <Search />
              {m.flow__lead()}
            </Button>
          )}
        </div>
        {pending && <RequestNotice job={job} item={pending} />}
        {job.lastAction && <p className="text-sm">{asI18n(job.lastAction)}</p>}
      </section>
      <section className="space-y-4 rounded-xl border bg-background p-5">
        <h2 className="text-xl font-semibold">{m.flow__draft()}</h2>
        <p className="text-sm text-muted-foreground">{m.flow__draftHint()}</p>
        <Textarea
          aria-label={m.flow__message()}
          rows={10}
          value={message}
          onChange={(e) => set({ ...edit, message: e.target.value })}
        />
        <div className="flex flex-wrap gap-2">
          <Button
            size="sm"
            disabled={!valid || change.isPending}
            onClick={() =>
              change.mutate(
                { jobId: job.id, version: job.version, patch: { profile, lead, message } },
                { onSuccess: () => set({}) },
              )
            }
          >
            {m.flow__save()}
          </Button>
          <Button size="sm" variant="outline" onClick={() => set({ ...edit, message: draft })}>
            {m.flow__rebuild()}
          </Button>
          <CopyButton key={message} label={m.flow__copyMessage()} text={message} />
        </div>
        {change.isError && <p role="alert">{m.flow__error()}</p>}
        {change.isSuccess && !dirty && <p role="status">{m.flow__saved()}</p>}
      </section>
    </div>
  )
}
