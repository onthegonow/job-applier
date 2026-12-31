import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useId } from 'react'
import { Label } from '@project/blocks/ui/label'
import { NativeSelect, NativeSelectOption } from '@project/blocks/ui/native-select'
import { m } from '@/i18n/messages'
import { byField, unlike, useAutosave } from '@/lib/autosave'
import { desktop } from '@/lib/desktop'
import { SaveState } from './SaveState'

const queryKey = ['refresh-intervals']
const read = () => desktop.post('/editor/refresh/intervals', {})
type Intervals = Awaited<ReturnType<typeof read>>
type Choice = Required<Parameters<typeof desktop.post<'/editor/refresh/intervals'>>[1]>
const choices = [0, 1, 3, 6, 12, 24]

export const useIntervals = () => useQuery({ queryKey, queryFn: read })
/** 0 is off. */
export const everyText = (hours: number) =>
  !hours ? m.refresh__off() : hours === 1 ? m.refresh__hourly() : m.refresh__every({ hours })

/** How often email and LinkedIn are checked for replies. */
export function CheckIntervals({ mailbox }: { mailbox: boolean }) {
  const client = useQueryClient()
  const id = useId()
  const saved = useIntervals()
  const { now, change, ...saving } = useAutosave<Intervals, Intervals>({
    name: 'refresh-intervals',
    queryKey,
    view: saved.data,
    read,
    saved: (view) => view,
    merge: byField,
    // Only what changed is sent, and that was picked from the list.
    send: (next, view) =>
      desktop.post('/editor/refresh/intervals', unlike(next, view) as Partial<Choice>),
    onSaved: () => {
      void client.invalidateQueries({ queryKey: ['actions'] })
      void client.invalidateQueries({ queryKey: ['mail-settings'] })
    },
  })
  if (!now) return saved.isError ? <p role="alert">{m.flow__error()}</p> : null
  return (
    <section className="space-y-4">
      <p>{m.refresh__help()}</p>
      <div className="grid gap-4 sm:grid-cols-2">
        {(
          [
            ['email', m.refresh__emailInterval()],
            ['linkedin', m.refresh__linkedinInterval()],
          ] as const
        ).map(([kind, label]) => (
          <div key={kind} className="space-y-1.5">
            <Label htmlFor={`${id}-${kind}`}>{label}</Label>
            <NativeSelect
              id={`${id}-${kind}`}
              value={now[kind]}
              aria-describedby={kind === 'email' && !mailbox ? `${id}-mailbox` : undefined}
              onChange={(event) => {
                const hours = Number(event.currentTarget.value)
                change((all) => ({ ...all, [kind]: hours }))
              }}
            >
              {/* A number the person wrote into the settings file stays one of the choices. */}
              {[...new Set([...choices, now[kind]])]
                .sort((a, b) => a - b)
                .map((hours) => (
                  <NativeSelectOption key={hours} value={hours}>
                    {everyText(hours)}
                  </NativeSelectOption>
                ))}
            </NativeSelect>
            {kind === 'email' && !mailbox && (
              <p id={`${id}-mailbox`} className="text-muted-foreground">
                {m.refresh__needsMailbox()}
              </p>
            )}
          </div>
        ))}
      </div>
      <SaveState {...saving} saved />
    </section>
  )
}
