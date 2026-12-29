import { Check, type LucideIcon } from 'lucide-react'
import { useId, type ReactNode, type Ref } from 'react'
import type { I18nString } from '@pikku/react'
import { Button } from '@project/blocks/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@project/blocks/ui/collapsible'
import { m } from '@/i18n/messages'

type Place = {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** For a link that leads here. It lands on the button that opens the section. */
  ref?: Ref<HTMLButtonElement>
}
export type SectionPlace = Place

/** One part of Settings. Closed, it is one line with its result. A step also has its number. */
export function Section({
  title,
  result,
  step,
  last,
  icon: Icon,
  done,
  open,
  onOpenChange,
  ref,
  children,
}: Place & {
  title: I18nString
  result?: I18nString | null
  step?: number
  /** The last step joins no other one. */
  last?: boolean
  icon?: LucideIcon
  done?: boolean
  children: ReactNode
}) {
  const id = useId()
  return (
    <Collapsible open={open} onOpenChange={onOpenChange} role="group" aria-labelledby={id}>
      <div className="flex gap-3 px-4 md:gap-4 md:px-6">
        <div aria-hidden className="relative w-7 shrink-0">
          {step && !last && (
            <span
              className={`absolute inset-x-0 top-11 -bottom-3 mx-auto w-px ${done ? 'bg-primary' : 'bg-border'} ${open ? 'max-sm:hidden' : ''}`}
            />
          )}
          <span
            className={`mt-3.5 flex size-7 items-center justify-center rounded-full border text-sm font-medium tabular-nums ${
              !step
                ? 'border-transparent text-muted-foreground'
                : done
                  ? 'border-primary bg-primary text-primary-foreground'
                  : open
                    ? 'border-primary bg-background text-foreground'
                    : 'border-input bg-background text-muted-foreground'
            }`}
          >
            {Icon ? <Icon className="size-4" /> : done ? <Check className="size-4" /> : step}
          </span>
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex min-h-14 items-center gap-3 py-2">
            <div className="min-w-0 flex-1 sm:flex sm:items-baseline sm:gap-4">
              <h2 id={id} className="shrink-0 font-semibold sm:w-44">
                {title}
              </h2>
              {result && (
                <p className="line-clamp-2 min-w-0 text-sm wrap-anywhere text-muted-foreground sm:line-clamp-1">
                  {result}
                </p>
              )}
            </div>
            <CollapsibleTrigger asChild>
              <Button
                ref={ref}
                size="sm"
                variant="ghost"
                className="-me-3"
                aria-label={
                  open
                    ? m.settings__closeLabel({ title })
                    : done
                      ? m.settings__editLabel({ title })
                      : m.settings__openLabel({ title })
                }
              >
                {open ? m.settings__close() : done ? m.settings__edit() : m.settings__open()}
              </Button>
            </CollapsibleTrigger>
          </div>
          <CollapsibleContent>
            <div className="space-y-6 pt-1 pb-8 text-sm max-sm:-ms-10">{children}</div>
          </CollapsibleContent>
        </div>
      </div>
    </Collapsible>
  )
}
