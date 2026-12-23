import type { ReactNode } from 'react'
import type { I18nString } from '@pikku/react'
import { ChevronRight } from 'lucide-react'
import { Card } from '@project/blocks/ui/card'
import { Button } from '@project/blocks/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@project/blocks/ui/collapsible'

export function Disclosure({
  label,
  children,
  className,
  panel,
}: {
  label: I18nString
  children: ReactNode
  className?: string
  panel?: boolean
}) {
  const content = (
    <Collapsible className={className}>
      <CollapsibleTrigger asChild>
        <Button type="button" className="group" variant="ghost" size="cell">
          <ChevronRight className="size-4 transition-transform group-aria-expanded:rotate-90 rtl:rotate-180" />
          {label}
        </Button>
      </CollapsibleTrigger>
      <CollapsibleContent forceMount className="data-[state=closed]:hidden">
        {children}
      </CollapsibleContent>
    </Collapsible>
  )
  return panel ? <Card variant="panel">{content}</Card> : content
}
