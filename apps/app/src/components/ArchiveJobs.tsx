import { useQueryClient } from '@tanstack/react-query'
import { ArchiveRestore, CircleOff, ThumbsDown } from 'lucide-react'
import { Button } from '@project/blocks/ui/button'
import { NativeSelect, NativeSelectOption } from '@project/blocks/ui/native-select'
import { toast } from '@project/blocks/ui/sonner'
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '@project/blocks/ui/tooltip'
import { m } from '@/i18n/messages'
import {
  isSubmitted,
  jobName,
  trackerKey,
  useArchiveJobs,
  type Job,
  type TrackerData,
} from '@/lib/tracker'

export type Reason = NonNullable<Job['archived']>['reason']
/** The name of its toast, and of the place on the page that shows it. */
export const archived = 'archived'

const reasons = [
  { reason: 'not_a_fit', name: m.flow__notAFit, Icon: ThumbsDown },
  { reason: 'unavailable', name: m.flow__unavailable, Icon: CircleOff },
] as const
const nameOf = (reason: Reason) => reasons.find((each) => each.reason === reason)!.name()

/** Archives a job for a reason, or restores it. An archive can be undone right after it. */
export function useArchive() {
  const client = useQueryClient()
  const { mutate, isPending } = useArchiveJobs()
  const set = (job: Job, reason: Reason | null) =>
    mutate(
      { jobs: [{ jobId: job.id, version: job.version }], reason },
      {
        onSuccess: () => {
          if (!reason) toast.dismiss(archived)
          else if (!job.hiddenFromTracker) offerUndo(job, reason)
        },
        onError: () => toast.error(m.flow__archiveFailed(), { id: archived, toasterId: archived }),
      },
    )
  const offerUndo = (job: Job, reason: Reason) =>
    toast(m.flow__archivedOne({ reason: nameOf(reason), title: jobName(job) }), {
      ...{ id: archived, toasterId: archived, duration: 20_000 },
      action: {
        label: m.job__undo(),
        // The list was read again since, so this is the version that the archive left.
        onClick: () => {
          const now = client
            .getQueryData<TrackerData>(trackerKey)
            ?.jobs.find(({ id, hiddenFromTracker }) => hiddenFromTracker && id === job.id)
          if (now) set(now, null)
        },
      },
    })
  return { set, isPending }
}

/** One press in the row takes the job out of the list, and the press is the reason. */
export function ArchiveOne({ job }: { job: Job }) {
  const { set, isPending } = useArchive()
  if (isSubmitted(job)) return null
  return (
    <TooltipProvider>
      {reasons.map(({ reason, name, Icon }) => (
        <Tooltip key={reason}>
          <TooltipTrigger asChild>
            <Button
              variant="ghost"
              size="icon-sm"
              className="-my-1.5"
              aria-label={m.flow__archiveAs({ reason: name(), title: jobName(job) })}
              disabled={isPending}
              onClick={() => set(job, reason)}
            >
              <Icon className="text-muted-foreground" />
            </Button>
          </TooltipTrigger>
          <TooltipContent>{name()}</TooltipContent>
        </Tooltip>
      ))}
    </TooltipProvider>
  )
}

export function Restore({ job }: { job: Job }) {
  const { set, isPending } = useArchive()
  return (
    <Button
      size="sm"
      variant="outline"
      aria-label={m.flow__restoreJob({ title: jobName(job) })}
      disabled={isPending}
      onClick={() => set(job, null)}
    >
      <ArchiveRestore />
      {m.flow__restore()}
    </Button>
  )
}

/** Why an archived job left the list. It can be changed. Older ones were archived without it. */
export function ArchivedFor({ job, why }: { job: Job; why: NonNullable<Job['archived']> }) {
  const { set, isPending } = useArchive()
  return (
    <NativeSelect
      size="sm"
      className="mt-1"
      aria-label={m.flow__archivedFor({ title: jobName(job) })}
      disabled={isPending}
      value={why.reason}
      onChange={(event) => set(job, event.currentTarget.value as Reason)}
    >
      {reasons.map(({ reason, name }) => (
        <NativeSelectOption key={reason} value={reason}>
          {name()}
        </NativeSelectOption>
      ))}
    </NativeSelect>
  )
}
