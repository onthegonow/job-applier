import { useEffect } from 'react'
import { useMutation } from '@tanstack/react-query'
import { AppWindow } from 'lucide-react'
import { desktop } from '@/lib/desktop'
import type { Job } from '@/lib/tracker'
import { CompanyLink } from '../CompanySheet'
import { Button } from '@project/blocks/ui/button'
import { toast, Toaster } from '@project/blocks/ui/sonner'
import { m } from '@/i18n/messages'
import { readPane, writePane } from '@/lib/pane'

const help = 'https://developers.openai.com/codex/app/chrome-extension#upload-files'
const preference = 'upload-help'

export function ReviewAndSubmit({ jobId }: { jobId: string }) {
  const focus = useMutation({
    mutationFn: () => desktop.post('/editor/focus-application', { jobId }),
  })
  return (
    <div className="space-y-2">
      <p className="font-medium">{m.activity__reviewSubmit()}</p>
      <Button size="sm" variant="success" disabled={focus.isPending} onClick={() => focus.mutate()}>
        <AppWindow />
        {m.activity__show()}
      </Button>
      {(focus.isError || focus.data?.focused === false) && (
        <p role="alert">{m.activity__missing()}</p>
      )}
    </div>
  )
}

export function UploadHelp({
  intro,
  failure,
  ready,
}: {
  intro: boolean
  failure?: string
  ready?: Job
}) {
  const jobId = ready?.id
  const receipt = ready?.verifiedPages?.[0]?.receiptId ?? jobId
  useEffect(() => {
    if (!jobId || !receipt || readPane('ready:' + jobId) === receipt) return
    const remember = () => writePane('ready:' + jobId, receipt)
    const id = toast.success(m.activity__complete(), {
      description: (
        <div className="space-y-2">
          <CompanyLink jobId={jobId} />
          <ReviewAndSubmit jobId={jobId} />
        </div>
      ),
      duration: 15000,
      onDismiss: remember,
      onAutoClose: remember,
    })
    return () => {
      toast.dismiss(id)
    }
  }, [jobId, receipt])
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
