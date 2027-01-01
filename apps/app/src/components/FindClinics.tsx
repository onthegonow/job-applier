import { useId } from 'react'
import { Link } from '@tanstack/react-router'
import { ChevronDown } from 'lucide-react'
import { Button } from '@project/blocks/ui/button'
import { Checkbox } from '@project/blocks/ui/checkbox'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@project/blocks/ui/collapsible'
import { Input } from '@project/blocks/ui/input'
import { Label } from '@project/blocks/ui/label'
import { Textarea } from '@project/blocks/ui/textarea'
import { m } from '@/i18n/messages'
import {
  clinicSearchLines,
  useClinicSearch,
  useFindClinics,
  type ClinicSearch,
} from '@/lib/clinic-search'
import { useDraft } from '@/lib/draft'
import { kindLabels, kinds } from '@/lib/health'
import { refusedInPreview, whatFailed } from '@/lib/preview'
import { useViewOpen } from '@/lib/views'

type Wanted = Pick<ClinicSearch, 'city' | 'kinds' | 'pitch'>

/**
 * Starts the search and says where it is. The app does the work, so leaving the page stops nothing.
 * The fields can be folded away; how the search goes stays in sight.
 */
export function FindClinics({ open }: { open: boolean }) {
  const id = useId()
  const [shown, toggle] = useViewOpen('clinics:find', open)
  const { data, isPending } = useClinicSearch()
  const start = useFindClinics()
  const { draft, edit, saved } = useDraft<Wanted>('find-clinics')
  const run = data?.run
  const searching = start.isPending || run?.state === 'running'
  // The last search fills the fields, so another one needs only a press.
  const wanted: Wanted = {
    city: run?.city ?? '',
    kinds: run?.kinds ?? kinds,
    pitch: run?.pitch ?? '',
    ...draft,
  }
  const ready = wanted.city.trim().length > 1 && wanted.kinds.length > 0
  // A refusal to start is newer than the last run, until the next one runs.
  const refused = start.isError && !searching
  const sentences = refused
    ? [whatFailed(start.error, m.health__find_notStarted())]
    : run
      ? clinicSearchLines(run)
      : []
  const browser = run?.stop === 'browser' || run?.linkedin === 'sign_in'
  const assistant = refused ? !refusedInPreview(start.error) : run?.stop === 'assistant'
  const settings = assistant ? 'assistant' : browser && !refused ? 'browser' : null
  return (
    <Collapsible asChild open={shown} onOpenChange={toggle}>
      <section aria-labelledby={id + 'title'} className="space-y-3 text-sm">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <h2 id={id + 'title'}>
            <CollapsibleTrigger asChild>
              <Button size="sm" variant="outline" className="group">
                {m.health__find()}
                <ChevronDown className="transition-transform group-data-[state=open]:rotate-180" />
              </Button>
            </CollapsibleTrigger>
          </h2>
          <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
            <p role="status" className="min-w-0 wrap-anywhere text-muted-foreground">
              {sentences.map((sentence) => (
                <span key={sentence}>{sentence} </span>
              ))}
            </p>
            {!searching && settings && (
              <Button asChild size="inline" variant="link">
                <Link to="/app/settings" search={{ focus: settings }}>
                  {m.search__openSettings()}
                </Link>
              </Button>
            )}
          </div>
        </div>
        <CollapsibleContent>
          <div className="space-y-3 rounded-xl border bg-background p-4 shadow-sm">
            <p className="max-w-prose text-muted-foreground">{m.health__find_intro()}</p>
            {/* The fields must not change under the person's hands once the last search is known. */}
            {!isPending && (
              <form
                className="space-y-3"
                onSubmit={(event) => {
                  event.preventDefault()
                  if (!ready || searching) return
                  start.mutate(wanted, { onSuccess: ({ started }) => started && saved(wanted) })
                }}
              >
                <div className="flex flex-wrap items-end gap-3">
                  <div className="grid min-w-56 gap-1.5">
                    <Label htmlFor={id + 'city'}>{m.health__city()}</Label>
                    <Input
                      id={id + 'city'}
                      value={wanted.city}
                      maxLength={200}
                      placeholder={m.health__find_cityExample()}
                      onChange={({ currentTarget }) => edit({ city: currentTarget.value })}
                    />
                  </div>
                  <Button type="submit" aria-disabled={!ready || searching}>
                    {searching ? m.health__find_searching() : m.health__find_start()}
                  </Button>
                </div>
                <div
                  role="group"
                  aria-label={m.health__kinds()}
                  className="flex flex-wrap items-center gap-x-4 gap-y-2"
                >
                  {kinds.map((kind) => (
                    <Label key={kind}>
                      <Checkbox
                        checked={wanted.kinds.includes(kind)}
                        onCheckedChange={(on) =>
                          edit({
                            kinds: kinds.filter((each) =>
                              each === kind ? on === true : wanted.kinds.includes(each),
                            ),
                          })
                        }
                      />
                      {kindLabels[kind]()}
                    </Label>
                  ))}
                </div>
                <Collapsible defaultOpen={!!wanted.pitch}>
                  <CollapsibleTrigger asChild>
                    <Button type="button" size="sm" variant="ghost" className="group">
                      {m.health__find_draft()}
                      <ChevronDown className="transition-transform group-data-[state=open]:rotate-180" />
                    </Button>
                  </CollapsibleTrigger>
                  <CollapsibleContent>
                    <div className="mt-2 grid max-w-prose gap-1.5">
                      <Label htmlFor={id + 'pitch'}>{m.health__find_pitch()}</Label>
                      <Textarea
                        id={id + 'pitch'}
                        value={wanted.pitch}
                        rows={4}
                        maxLength={3000}
                        aria-describedby={id + 'hint'}
                        onChange={({ currentTarget }) => edit({ pitch: currentTarget.value })}
                      />
                      <p id={id + 'hint'} className="text-xs text-muted-foreground">
                        {m.health__find_pitchHint()}
                      </p>
                    </div>
                  </CollapsibleContent>
                </Collapsible>
              </form>
            )}
          </div>
        </CollapsibleContent>
      </section>
    </Collapsible>
  )
}
