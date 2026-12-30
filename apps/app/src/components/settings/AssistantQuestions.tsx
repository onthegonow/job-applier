import { useRef } from 'react'
import { Button } from '@project/blocks/ui/button'
import picture from '@/assets/always-allow.webp?url'
import { m } from '@/i18n/messages'
import { whatFailed } from '@/lib/preview'
import type { Assistant } from '@/lib/provider'
import { useChange } from './AssistantRow'

/** Lets the assistant use the app's harmless tools without a question each time. */
export function AssistantQuestions({ name, questions }: Assistant) {
  const change = useChange()
  const main = useRef<HTMLButtonElement>(null)
  if (!questions) return null
  const { off, works } = questions
  const press = (unasked: boolean, then?: () => void) => {
    if (!change.isPending) change.mutate({ unasked }, { onSuccess: then })
  }
  return (
    <>
      <p role="status">{off ? m.questions__helpOn({ name }) : m.questions__helpOff({ name })}</p>
      <div className="flex flex-wrap gap-2">
        {/* One button that changes its label. It is never disabled, which would drop focus. */}
        <Button
          ref={main}
          size="sm"
          variant={off ? 'outline' : 'default'}
          aria-disabled={change.isPending}
          onClick={() => press(!off)}
        >
          {off ? m.questions__forbid({ name }) : m.questions__allow({ name })}
        </Button>
        {off === null && (
          <Button
            size="sm"
            variant="ghost"
            aria-disabled={change.isPending}
            // This button goes away, so focus moves to the one beside it.
            onClick={() => press(false, () => main.current?.focus())}
          >
            {m.questions__skip()}
          </Button>
        )}
      </div>
      {change.isError && (
        <p role="alert" className="text-destructive">
          {whatFailed(change.error, m.questions__failed())}
        </p>
      )}
      {/* By hand, until the plugin is known to pass the choice on. */}
      {!(off && works) && (
        <div className="space-y-4">
          <p>{m.questions__manual()}</p>
          <img
            src={picture}
            alt={m.questions__picture({ name })}
            className="w-full max-w-2xl rounded-lg border"
          />
          <ol className="list-decimal space-y-2 ps-7 text-lg font-medium">
            <li>{m.questions__step1({ name })}</li>
            <li>{m.questions__step2()}</li>
            <li>{m.questions__step3()}</li>
          </ol>
        </div>
      )}
    </>
  )
}
