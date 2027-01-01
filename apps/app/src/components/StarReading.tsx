import { useId, useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Button } from '@project/blocks/ui/button'
import { Checkbox } from '@project/blocks/ui/checkbox'
import { Label } from '@project/blocks/ui/label'
import { Popover, PopoverContent, PopoverTrigger } from '@project/blocks/ui/popover'
import { Textarea } from '@project/blocks/ui/textarea'
import { asI18n, m } from '@/i18n/messages'
import { useTyped } from '@/lib/autosave'
import { desktop } from '@/lib/desktop'
import { factorNames } from '@/lib/onboarding'
import { jobName, trackerKey, useTracker, type Job } from '@/lib/tracker'
import {
  factors,
  type Factor,
} from '../../../../packages/functions/src/job-applier/search-priorities.schemas'

type Learned = NonNullable<Job['learned']>
type Reason = NonNullable<Learned['corrected']>
const none: Reason = { factors: [], note: '' }

const namesOf = (these: Factor[]) => these.map((factor) => factorNames[factor]()).join(', ')

/** What the app took from the star, in one line. */
function line({ state, applied, despite, because, corrected }: Learned, scoring: boolean) {
  if (state === 'refused') return m.learned__nothing()
  if (state === 'waiting')
    return (scoring ? m.learned__waiting : m.learned__given)({
      why: [namesOf(corrected?.factors ?? []), corrected?.note].filter(Boolean).join(', '),
    })
  return [
    despite.length > 0 &&
      (applied ? m.learned__applied : m.learned__starred)({ factors: namesOf(despite) }),
    because.length > 0 && m.learned__because({ why: because.join(', ') }),
  ]
    .filter(Boolean)
    .join(' ')
}

/** The reasons to tick, and a field for the person's own words. Each is saved by itself. */
function Why({ choiceId, given, save }: { choiceId: number; given: Reason; save: Save }) {
  const id = useId()
  const typed = useTyped<'note'>('star-reason:' + choiceId, (_field, note) => {
    if (note.trim() !== given.note) save({ ...given, note: note.trim() })
  })
  return (
    <div className="space-y-3 text-sm">
      <p className="font-medium">{m.learned__ask()}</p>
      <div className="grid grid-cols-2 gap-2">
        {factors.map((factor) => (
          <Label key={factor} htmlFor={id + factor}>
            <Checkbox
              id={id + factor}
              checked={given.factors.includes(factor)}
              onCheckedChange={(on) =>
                save({
                  ...given,
                  factors: factors.filter((each) =>
                    each === factor ? on === true : given.factors.includes(each),
                  ),
                })
              }
            />
            {factorNames[factor]()}
          </Label>
        ))}
      </div>
      <Textarea
        aria-label={m.learned__own()}
        placeholder={m.learned__own()}
        maxLength={300}
        value={typed.text('note', given.note)}
        onChange={(event) => typed.type('note', event.target.value)}
        onBlur={() => typed.leave('note')}
      />
    </div>
  )
}
type Save = (reason: Reason) => void

/** Under a starred job: why the app thinks it was starred, and the way to say it was not that. */
export function StarReading({ job, learned }: { job: Job; learned: Learned }) {
  const scoring = useTracker().data?.scoring ?? false
  const client = useQueryClient()
  const { choiceId, state, corrected } = learned
  const [open, setOpen] = useState(false)
  const correct = useMutation({
    mutationFn: (reason: Reason) =>
      desktop.post('/search/choices/correct', { choiceId, ...reason }),
    onSettled: () =>
      Promise.all(
        [trackerKey, ['resume-rules']].map((queryKey) => client.invalidateQueries({ queryKey })),
      ),
  })
  const text = line(learned, scoring)
  if (!text) return null
  // What was ticked shows at once, before it is saved.
  const given = (correct.isPending ? correct.variables : corrected) ?? none
  return (
    <div className="mt-1 text-xs whitespace-normal text-muted-foreground">
      <p className="wrap-anywhere">{asI18n(text)}</p>
      <Popover
        open={open}
        onOpenChange={(next) => {
          setOpen(next)
          // The press itself takes it back. Saying why is up to them.
          if (next && state === 'read') correct.mutate(none)
        }}
      >
        <PopoverTrigger asChild>
          <Button size="inline" variant="link">
            {state === 'read' ? m.learned__not() : m.learned__say()}
            <span className="sr-only">{jobName(job)}</span>
          </Button>
        </PopoverTrigger>
        <PopoverContent align="start" aria-label={m.learned__ask()}>
          <Why choiceId={choiceId} given={given} save={(reason) => correct.mutate(reason)} />
        </PopoverContent>
      </Popover>
      {correct.isError && <p role="alert">{m.flow__error()}</p>}
    </div>
  )
}
