import { useContext, useEffect } from 'react'
import { useIsMutating, useMutation } from '@tanstack/react-query'
import { AppWindow, SquareCheckBig } from 'lucide-react'
import { desktop, PendingSaveContext } from '@/lib/desktop'
import { useChange, type Job } from '@/lib/tracker'
import { Button } from '@project/blocks/ui/button'
import { toast, Toaster } from '@project/blocks/ui/sonner'
import { m } from '@/i18n/messages'
import { readPane, writePane } from '@/lib/pane'

const help = 'https://developers.openai.com/codex/app/chrome-extension#upload-files'
const preference = 'upload-help'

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
      {change.isError && <p role="alert">{m.flow__error()}</p>}
      {(focus.isError || focus.data?.focused === false) && (
        <p role="alert">{m.activity__missing()}</p>
      )}
    </div>
  )
}

export function UploadHelp({ intro, failure }: { intro: boolean; failure?: string }) {
  useEffect(() => {
    if (!intro && !failure) return
    const dismissed = readPane(preference)
    if (dismissed && (!failure || dismissed === failure)) return
    const remember = () => writePane(preference, failure ?? 'seen')
    const notify = failure ? toast.warning : toast.info
    const id = notify(
      <>
        {m.forms__uploadHelp()}
        <Button variant="link" size="inline" asChild>
          <a href={help} target="_blank" rel="noreferrer" title={help}>
            {m.forms__uploadLink()}
          </a>
        </Button>
        {m.forms__uploadDetails()}
      </>,
      { duration: failure ? Infinity : 15000, onDismiss: remember, onAutoClose: remember },
    )
    return () => {
      toast.dismiss(id)
    }
  }, [failure, intro])

  // Anchor Sonner to the bottom of the header, even when the workflow bar wraps.
  return (
    <div className="absolute inset-x-0 top-full z-30 transform-gpu">
      <Toaster
        position="top-center"
        richColors
        closeButton
        offset={{ top: 16 }}
        mobileOffset={{ top: 16 }}
        toastOptions={{ closeButtonAriaLabel: m.job__close() }}
      />
    </div>
  )
}
