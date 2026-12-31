import { Badge } from '@project/blocks/ui/badge'
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '@project/blocks/ui/tooltip'
import { m } from '@/i18n/messages'

/**
 * Marks wording the person approved before, or an adaptation of it. The job it is from shows on hover
 * and on focus.
 */
export function Reused({ job, adapted = false }: { job: string; adapted?: boolean }) {
  return (
    <TooltipProvider>
      <Tooltip>
        <Badge asChild variant="tag">
          <TooltipTrigger>{adapted ? m.changes__adapted() : m.changes__reused()}</TooltipTrigger>
        </Badge>
        <TooltipContent className="max-w-64">
          {adapted ? m.changes__adaptedFrom({ job }) : m.changes__approved({ job })}
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  )
}
