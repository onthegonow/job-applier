import { problem } from '@/lib/preview'
import { useIsMutating } from '@tanstack/react-query'
import { useRequirements } from '@/components/editor/Requirements'
import { Link, useRouterState } from '@tanstack/react-router'
import { FileText, ListChecks, Mail, Users } from 'lucide-react'
import { m } from '@/i18n/messages'
import { cn } from '@project/blocks/lib/utils'
import { Button } from '@project/blocks/ui/button'
import { Checkbox } from '@project/blocks/ui/checkbox'
import { isSubmitted, useChange, type Job, type Step } from '@/lib/tracker'
export function useNavItems() {
  return [
    { step: 'resume', to: '/app/resume', label: m.nav__home(), Icon: FileText },
    { step: 'form', to: '/app/forms', label: m.nav__forms(), Icon: ListChecks },
    { step: 'letter', to: '/app/letters', label: m.nav__letters(), Icon: Mail },
    { step: 'outreach', to: '/app/outreach', label: m.nav__outreach(), Icon: Users },
  ] as const
}
export function Steps({ job, documentBusy }: { job: Job; documentBusy: boolean }) {
  const { items: criteria, loading } = useRequirements(
    isSubmitted(job) || job.completed.includes('resume') ? '' : job.id,
  )
  const savingCitations = useIsMutating({ mutationKey: ['citations', job.id] }) > 0
  const path = useRouterState({ select: (s) => s.location.pathname })
  const change = useChange()
  function toggle(step: Step) {
    const completed = job.completed.includes(step)
      ? job.completed.filter((s) => s !== step)
      : [...job.completed, step]
    const resumeCriteria =
      step === 'resume' && completed.includes('resume')
        ? criteria.map(({ text, quote, group }) => ({ text, quote, group }))
        : undefined
    change.mutate({ jobId: job.id, version: job.version, patch: { completed }, resumeCriteria })
  }
  const items = useNavItems()
  return (
    <div className="border-t bg-background">
      <nav className="mx-auto grid max-w-screen-2xl grid-cols-2 px-3 sm:grid-cols-4 md:px-6">
        {items.map(({ step, label, to, Icon }, i) => {
          const inactive = step === 'letter' && job.cover !== 'allowed'
          const complete = !inactive && job.completed.includes(step)
          const current = path === to
          return (
            <div
              key={step}
              className={cn(
                'flex min-w-0 items-center gap-2 border-b-2 border-transparent px-2 text-sm sm:px-3',
                inactive && 'bg-muted/40 text-muted-foreground',
                !inactive && !complete && 'text-muted-foreground hover:bg-muted',
                !complete && current && !inactive && 'border-primary bg-muted/60 text-foreground',
                complete && 'bg-score-high/40 text-score-ink hover:bg-score-high/75',
                complete && current && 'border-filled bg-score-high hover:bg-score-high',
              )}
            >
              <Checkbox
                aria-label={m.flow__mark({ step: label })}
                variant={complete ? 'filled' : 'default'}
                checked={complete}
                disabled={
                  inactive ||
                  (step !== 'outreach' && isSubmitted(job)) ||
                  change.isPending ||
                  (!complete &&
                    ((step === 'resume' && (savingCitations || loading)) ||
                      (documentBusy && current)))
                }
                onCheckedChange={() => toggle(step)}
              />
              <Button asChild variant="navigation" size="step" className="min-w-0 flex-1">
                <Link
                  to={to}
                  search={{ jobId: job.id }}
                  disabled={inactive}
                  aria-current={current ? 'step' : undefined}
                >
                  <Icon
                    className={cn('hidden size-4 shrink-0 lg:block', complete && 'text-filled')}
                  />
                  <span className="flex flex-col">
                    <span className={cn('text-xs', complete && 'text-filled')}>
                      {complete
                        ? m.flow__stepComplete({ number: i + 1 })
                        : m.flow__step({ number: i + 1 })}
                    </span>
                    <span className="flex flex-wrap items-baseline gap-x-2 font-medium">
                      {label}
                      {inactive && <span className="text-xs font-normal">{m.flow__wait()}</span>}
                    </span>
                  </span>
                </Link>
              </Button>
            </div>
          )
        })}
      </nav>
      {change.isError && (
        <p role="alert" className="text-sm text-destructive">
          {problem(change.error, m.flow__error())}
        </p>
      )}
    </div>
  )
}
