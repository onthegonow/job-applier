import { ArrowUpRight } from 'lucide-react'
import { Button } from '@project/blocks/ui/button'
import { asI18n } from '@/i18n/messages'
import { type Job, useTracker } from '@/lib/tracker'

export function ListingLink({ job, label = job.source }: { job: Job; label?: string }) {
  return (
    <Button asChild size="inline" variant="link">
      <a href={job.url} rel="noreferrer" target="_blank">
        {asI18n(label)}
        <ArrowUpRight className="size-3" />
      </a>
    </Button>
  )
}

export function JobIdLink({ id }: { id: string }) {
  const { data } = useTracker()
  const job = data?.jobs.find((j) => j.id === id)
  return job ? <ListingLink job={job} label={id} /> : asI18n(id)
}
