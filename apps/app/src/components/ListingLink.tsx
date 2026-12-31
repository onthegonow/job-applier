import { ArrowUpRight, ExternalLink } from 'lucide-react'
import { Button } from '@project/blocks/ui/button'
import { asI18n } from '@/i18n/messages'
import { Hint } from './Hint'
import { type Job, useTracker } from '@/lib/tracker'

export function ListingLink({
  job,
  label = job.source,
}: {
  job: Pick<Job, 'url' | 'source'>
  label?: string
}) {
  // A job the person described may have no page.
  if (!job.url) return asI18n(label)
  return (
    <Button asChild size="inline" variant="link">
      <a href={job.url} rel="noreferrer" target="_blank">
        {asI18n(label)}
        <ArrowUpRight className="size-3" />
      </a>
    </Button>
  )
}

/** The same link as a button, for a row of controls. */
export function ListingButton({ job }: { job: Job }) {
  if (!job.url) return <span className="text-xs text-muted-foreground">{asI18n(job.source)}</span>
  return (
    <Hint text={job.source}>
      <Button asChild size="sm" variant="outline">
        <a href={job.url} rel="noreferrer" target="_blank">
          <ExternalLink />
          <span>{asI18n(job.source)}</span>
        </a>
      </Button>
    </Hint>
  )
}

export function JobIdLink({ id }: { id: string }) {
  const { data } = useTracker()
  const job = data?.jobs.find((j) => j.id === id)
  return job ? <ListingLink job={job} label={id} /> : asI18n(id)
}
