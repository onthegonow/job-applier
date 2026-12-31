import { Badge } from '@project/blocks/ui/badge'
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '@project/blocks/ui/tooltip'
import { m } from '@/i18n/messages'

/** Marks wording the person approved before. The job it is from shows on hover and on focus. */
export function Reused({ job }: { job: string }) {
  return (
    <TooltipProvider>
      <Tooltip>
        <Badge asChild variant="tag">
          <TooltipTrigger>{m.changes__reused()}</TooltipTrigger>
        </Badge>
        <TooltipContent className="max-w-64">{m.changes__approved({ job })}</TooltipContent>
      </Tooltip>
    </TooltipProvider>
  )
}
