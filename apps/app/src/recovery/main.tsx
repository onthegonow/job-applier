import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { Button } from '@project/blocks/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@project/blocks/ui/dialog'
import { UpdatePanel } from '@/components/UpdatePanel'
import { asI18n, m } from '@/i18n/messages'
import { useAppUpdate, type AppUpdate } from '@/lib/updates'
import settings from '../../../../release/settings.json'
import '@/styles/globals.css'

// The page inside the Mac app. It is shown while the server is away, because it could not
// start or is making way for an update, and from the menu bar's update item. Nothing here
// may need the server.

/** Names and codes only. The message can hold a path, so it stays out. */
function draft(update: AppUpdate, code: string) {
  return {
    subject: `Job Applier ${update.installed}: ${code} at start`,
    body: [
      `Version: ${update.installed}`,
      `System: ${update.system}`,
      'Assistant: none',
      'Doing: Starting Job Applier',
      'Workflow: none',
      'Step: none',
      `Error code: ${code}`,
    ].join('\n'),
  }
}

function Report({ update, code }: { update: AppUpdate; code: string }) {
  const { subject, body } = draft(update, code)
  const email = `mailto:${settings.supportEmail}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`
  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button variant="ghost">{m.recovery__report()}</Button>
      </DialogTrigger>
      <DialogContent closeLabel={m.recovery__report_close()}>
        <DialogHeader>
          <DialogTitle>{m.recovery__report()}</DialogTitle>
          <DialogDescription>{m.recovery__report_description()}</DialogDescription>
        </DialogHeader>
        <div className="space-y-2 text-sm">
          <p>{m.recovery__report_to({ address: settings.supportEmail })}</p>
          <p className="font-medium">{asI18n(subject)}</p>
          <p className="whitespace-pre-line">{asI18n(body)}</p>
        </div>
        <Button asChild>
          <a href={email}>{m.recovery__report_open()}</a>
        </Button>
      </DialogContent>
    </Dialog>
  )
}

function Recovery() {
  const { update, ask } = useAppUpdate()
  if (!update) return null
  const { page, message } = update
  const title =
    page === 'failed'
      ? m.recovery__failed()
      : page === 'updating'
        ? m.recovery__updating()
        : page === 'ready'
          ? m.update__title()
          : m.recovery__starting()
  return (
    <main className="mx-auto max-w-xl space-y-8 p-10 text-sm leading-6">
      <div className="space-y-4">
        <h1 className="text-2xl font-semibold">{title}</h1>
        {message && <p role="alert">{asI18n(message.text)}</p>}
        {message && (
          <div className="flex flex-wrap gap-2">
            <Button
              disabled={!['idle', 'checking', 'downloading'].includes(update.phase)}
              onClick={() => ask(['server_retry'])}
            >
              {m.recovery__retry()}
            </Button>
            <Report update={update} code={message.code} />
          </div>
        )}
      </div>
      <section className="space-y-3 border-t pt-6">
        {page !== 'ready' && <h2 className="text-base font-semibold">{m.update__title()}</h2>}
        <p className="text-muted-foreground">
          {m.update__installed({ version: update.installed })}
        </p>
        <UpdatePanel update={update} ask={ask} />
      </section>
    </main>
  )
}

const root = document.getElementById('root')
if (root)
  createRoot(root).render(
    <StrictMode>
      <QueryClientProvider client={new QueryClient()}>
        <Recovery />
      </QueryClientProvider>
    </StrictMode>,
  )
