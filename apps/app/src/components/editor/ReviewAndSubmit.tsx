import { problem } from '@/lib/preview'
import { useContext } from 'react'
import { useIsMutating, useMutation } from '@tanstack/react-query'
import { AppWindow, SquareCheckBig } from 'lucide-react'
import { desktop, PendingSaveContext } from '@/lib/desktop'
import { useChange, type Job } from '@/lib/tracker'
import { Button } from '@project/blocks/ui/button'
import { m } from '@/i18n/messages'

export function ReviewAndSubmit({ job }: { job: Job }) {
  const jobId = job.id
  const change = useChange()
  const pending = useContext(PendingSaveContext)
  const busy = useIsMutating() > 0
  const focus = useMutation({
    mutationFn: () => desktop.post('/editor/focus-application', { jobId }),
  })
  return (
    <div className="w-full min-w-0 space-y-2">
      <p className="font-medium">{m.activity__reviewSubmit()}</p>
      <Button size="sm" variant="outline" disabled={focus.isPending} onClick={() => focus.mutate()}>
        <AppWindow />
        {m.activity__show()}
      </Button>
      <Button
        size="confirm"
        variant="submitted"
        disabled={busy || pending || change.isPending}
        onClick={() => change.mutate({ jobId, version: job.version, confirmSubmission: true })}
      >
        <SquareCheckBig aria-hidden className="size-5" />
        {m.activity__submitted()}
      </Button>
      <p className="text-xs text-muted-foreground">{m.activity__locks()}</p>
      {change.isError && <p role="alert">{problem(change.error, m.flow__error())}</p>}
      {(focus.isError || focus.data?.focused === false) && (
        <p role="alert">{problem(focus.error, m.activity__missing())}</p>
      )}
    </div>
  )
}
