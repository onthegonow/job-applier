import { useMutation, useQuery } from '@tanstack/react-query'
import { asI18n } from '@pikku/react'
import { Bug } from 'lucide-react'
import { useId, useState } from 'react'
import { Button } from '@project/blocks/ui/button'
import { Checkbox } from '@project/blocks/ui/checkbox'
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@project/blocks/ui/dialog'
import { Label } from '@project/blocks/ui/label'
import { Textarea } from '@project/blocks/ui/textarea'
import { m } from '@/i18n/messages'
import { desktop } from '@/lib/desktop'

/** One report. Its ID stays the same when Send is pressed again, so it can only arrive once. */
function newReport() {
  return { reportId: crypto.randomUUID(), text: '', include: false }
}

export function BugReport() {
  const field = useId()
  const [open, setOpen] = useState(false)
  const [report, setReport] = useState(newReport)
  // Read once for each report. What is shown here is what is sent.
  const draft = useQuery({
    queryKey: ['bug-report', report.reportId],
    queryFn: () => desktop.post('/editor/bug-report', {}),
    enabled: open && report.include,
    networkMode: 'always',
    staleTime: Infinity,
    retry: false,
  })
  const details = report.include ? draft.data?.details : undefined
  const send = useMutation({
    networkMode: 'always',
    mutationFn: () =>
      desktop.post('/editor/bug-report/send', {
        reportId: report.reportId,
        text: report.text,
        details,
      }),
  })
  const show = (next: boolean) => {
    // Text that was not sent is still there when the dialog opens again.
    if (next && send.data) {
      setReport(newReport())
      send.reset()
    }
    setOpen(next)
  }

  return (
    <Dialog open={open} onOpenChange={show}>
      <DialogTrigger asChild>
        <Button variant="ghost" size="sm" title={m.bug__open()} aria-label={m.bug__open()}>
          <Bug aria-hidden className="size-4" />
          <span className="hidden 2xl:inline">{m.bug__open()}</span>
        </Button>
      </DialogTrigger>
      <DialogContent closeLabel={m.bug__close()}>
        <DialogHeader>
          <DialogTitle>{m.bug__open()}</DialogTitle>
          <DialogDescription>{m.bug__intro()}</DialogDescription>
        </DialogHeader>
        {send.data ? (
          <>
            <p role="status" className="text-sm">
              {send.data.sent ? m.bug__sent() : m.bug__kept()}
            </p>
            <DialogFooter>
              <DialogClose asChild>
                <Button>{m.bug__done()}</Button>
              </DialogClose>
            </DialogFooter>
          </>
        ) : (
          <form
            className="grid gap-4"
            onSubmit={(event) => {
              event.preventDefault()
              send.mutate()
            }}
          >
            <div className="grid gap-2">
              <Label htmlFor={field}>{m.bug__what()}</Label>
              <Textarea
                id={field}
                rows={5}
                maxLength={5000}
                value={report.text}
                disabled={send.isPending}
                aria-describedby={field + 'hint'}
                onChange={(event) => setReport({ ...report, text: event.target.value })}
              />
              <p id={field + 'hint'} className="text-xs text-muted-foreground">
                {m.bug__hint()}
              </p>
            </div>
            <Label>
              <Checkbox
                checked={report.include}
                disabled={send.isPending}
                onCheckedChange={(on) => setReport({ ...report, include: on === true })}
              />
              {m.bug__include()}
            </Label>
            {report.include && (
              <div className="grid gap-2 text-sm">
                <p>{m.bug__exact()}</p>
                {details !== undefined ? (
                  <pre className="max-h-48 overflow-auto rounded-md border bg-muted p-3 text-xs whitespace-pre-wrap">
                    {asI18n(details)}
                  </pre>
                ) : (
                  <p role="status">{draft.isError ? m.bug__noDetails() : m.bug__reading()}</p>
                )}
              </div>
            )}
            {send.isError && (
              <p role="alert" className="text-sm text-destructive">
                {m.bug__failed()}
              </p>
            )}
            <DialogFooter>
              <DialogClose asChild>
                <Button type="button" variant="outline">
                  {m.bug__cancel()}
                </Button>
              </DialogClose>
              <Button
                type="submit"
                disabled={
                  send.isPending || !report.text.trim() || (report.include && details === undefined)
                }
              >
                {send.isPending ? m.bug__sending() : m.bug__send()}
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  )
}
