import { useId, useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Plus } from 'lucide-react'
import type { I18nString } from '@pikku/react'
import { Button } from '@project/blocks/ui/button'
import { Card } from '@project/blocks/ui/card'
import { Input } from '@project/blocks/ui/input'
import { Label } from '@project/blocks/ui/label'
import { Textarea } from '@project/blocks/ui/textarea'
import { m } from '@/i18n/messages'
import { byField, unlike, useAutosave, useTyped } from '@/lib/autosave'
import { desktop } from '@/lib/desktop'
import { useDraft, writeDraft } from '@/lib/draft'
import { whatFailed } from '@/lib/preview'
import { trackerKey } from '@/lib/tracker'
import { readTracks, tracksKey, useTracks, type Track, type Tracks as View } from '@/lib/tracks'
import { trackLimits } from '../../../../../packages/functions/src/scoring/tracks.schemas'
import { SaveState } from './SaveState'

type Text = Pick<Track, 'name' | 'goal' | 'roles' | 'industries'>
type Field = keyof Text

const fields = {
  name: () => m.tracks__name(),
  goal: () => m.tracks__goal(),
  roles: () => m.tracks__roles(),
  industries: () => m.tracks__industries(),
}
const isList = (field: Field) => field === 'roles' || field === 'industries'
const split = (text: string) =>
  text
    .split(/[,\n]/)
    .map((item) => item.trim())
    .filter(Boolean)

function TextField({
  field,
  text,
  problem,
  onChange,
  onBlur,
}: {
  field: Field
  text: string
  problem?: I18nString
  onChange: (text: string) => void
  onBlur?: () => void
}) {
  const id = useId()
  const props = {
    id,
    value: text,
    'aria-invalid': !!problem,
    'aria-describedby': problem || isList(field) ? id + '-note' : undefined,
    onChange: ({ currentTarget }: { currentTarget: { value: string } }) =>
      onChange(currentTarget.value),
    onBlur,
  }
  return (
    <div className="min-w-0 space-y-1.5">
      <Label htmlFor={id}>{fields[field]()}</Label>
      {field === 'goal' ? (
        <Textarea {...props} rows={4} maxLength={trackLimits.goal} />
      ) : (
        <Input {...props} maxLength={field === 'name' ? trackLimits.name : undefined} />
      )}
      {(problem || isList(field)) && (
        <p
          id={id + '-note'}
          role={problem && 'alert'}
          className={problem ? 'text-destructive' : 'text-muted-foreground'}
        >
          {problem ?? m.tracks__commas()}
        </p>
      )}
    </div>
  )
}

/** Reads again what follows from the tracks: the list with its scores. */
function useFollow() {
  const client = useQueryClient()
  return () => void client.invalidateQueries({ queryKey: trackerKey })
}

function TrackCard({
  track,
  others,
  scoring,
  onRemove,
}: {
  track: Track
  others: Track[]
  scoring: boolean
  onRemove: () => void
}) {
  const { trackId } = track
  const textOf = ({ name, goal, roles, industries }: Text): Text => ({
    ...{ name, goal, roles, industries },
  })
  const { now, change, ...state } = useAutosave<Text, View>({
    name: 'track:' + trackId,
    queryKey: tracksKey,
    view: { tracks: [track], scoring },
    read: readTracks,
    saved: ({ tracks }) => textOf(tracks.find((each) => each.trackId === trackId) ?? track),
    merge: byField,
    send: (next, { tracks }) => {
      const before = tracks.find((each) => each.trackId === trackId) ?? track
      return desktop.post('/search/tracks/save', {
        ...unlike(next, textOf(before)),
        ...{ trackId, updatedAt: before.updatedAt },
      })
    },
    onSaved: useFollow(),
  })
  const typed = useTyped<Field>('track-text:' + trackId, (field, text) => {
    if (isList(field)) {
      const items = split(text)
      if (items.length > trackLimits.list || items.some((item) => item.length > trackLimits.item))
        return m.tracks__tooMany({ count: trackLimits.list })
      change((all) => ({ ...all, [field]: items }))
      return
    }
    const value = text.trim()
    if (!value) return m.targets__needsText()
    if (field === 'name' && others.some((each) => sameName(each.name, value)))
      return m.tracks__nameTaken()
    change((all) => ({ ...all, [field]: value }))
  })
  if (!now) return null
  const field = (name: Field) => {
    const kept = now[name]
    return (
      <TextField
        key={name}
        field={name}
        text={typed.text(name, typeof kept === 'string' ? kept : kept.join(', '))}
        problem={typed.problems[name]}
        onChange={(text) => typed.type(name, text)}
        onBlur={() => typed.leave(name)}
      />
    )
  }
  return (
    <Card variant="panel" role="group" aria-label={m.tracks__one({ name: now.name })}>
      <div className="space-y-4">
        {field('name')}
        {field('goal')}
        <div className="grid gap-4 sm:grid-cols-2">
          {field('roles')}
          {field('industries')}
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <SaveState {...state} saved scoring={scoring} />
        <Button
          type="button"
          size="sm"
          variant="ghost"
          className="ms-auto"
          aria-label={m.tracks__removeLabel({ name: now.name })}
          onClick={onRemove}
        >
          {m.tracks__remove()}
        </Button>
      </div>
    </Card>
  )
}

const newTrack = 'track-new'
const sameName = (a: string, b: string) => a.toLowerCase() === b.trim().toLowerCase()
const takeFocus = (button: HTMLButtonElement | null) => button?.focus()

/** The separate initiatives of the search, each with a goal. Jobs are compared inside each one. */
export function Tracks() {
  const client = useQueryClient()
  const follow = useFollow()
  const { data, isError, refetch } = useTracks()
  const { draft, edit } = useDraft<{ name: string; goal: string }>(newTrack)
  const [open, setOpen] = useState(false)
  const close = () => {
    writeDraft(newTrack, undefined)
    setOpen(false)
  }
  const settle = {
    onSuccess: (view: View) => {
      client.setQueryData<View>(tracksKey, view)
      follow()
    },
  }
  const add = useMutation({
    mutationFn: (text: { name: string; goal: string }) => desktop.post('/search/tracks/save', text),
    ...settle,
  })
  const remove = useMutation({
    mutationFn: ({ track, undo }: { track: Track; undo?: true }) =>
      desktop.post('/search/tracks/remove', { trackId: track.trackId, undo }),
    ...settle,
  })
  if (!data)
    return isError ? (
      <div role="alert" className="flex flex-wrap items-center gap-2">
        {m.targets__unreadable()}
        <Button size="sm" variant="outline" onClick={() => void refetch()}>
          {m.job__retry()}
        </Button>
      </div>
    ) : (
      <p role="status" className="text-muted-foreground">
        {m.targets__loading()}
      </p>
    )
  const { tracks, scoring } = data
  const text = { name: draft?.name ?? '', goal: draft?.goal ?? '' }
  const taken = tracks.some(({ name }) => sameName(name, text.name))
  const able = !!text.name.trim() && !!text.goal.trim() && !taken && !add.isPending
  const removed = remove.isSuccess && !remove.variables.undo ? remove.variables.track : undefined
  return (
    <div className="space-y-6">
      <p className="text-pretty">{m.tracks__intro()}</p>
      {tracks.map((track) => (
        <TrackCard
          key={track.trackId}
          track={track}
          others={tracks.filter((each) => each !== track)}
          scoring={scoring}
          onRemove={() => !remove.isPending && remove.mutate({ track })}
        />
      ))}
      {removed && (
        <div className="flex flex-wrap items-center gap-2">
          <p role="status">{m.tracks__removed({ name: removed.name })}</p>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            ref={takeFocus}
            onClick={() => remove.mutate({ track: removed, undo: true })}
          >
            {m.targets__undo()}
          </Button>
        </div>
      )}
      {remove.isError && (
        <p role="alert" className="text-destructive">
          {whatFailed(remove.error, m.targets__saveFailed())}
        </p>
      )}
      {open || draft ? (
        <form
          aria-label={m.tracks__add()}
          className="space-y-4"
          onSubmit={(event) => {
            event.preventDefault()
            if (able) add.mutate(text, { onSuccess: close })
          }}
        >
          <TextField
            field="name"
            text={text.name}
            problem={taken ? m.tracks__nameTaken() : undefined}
            onChange={(name) => edit({ ...text, name })}
          />
          <TextField field="goal" text={text.goal} onChange={(goal) => edit({ ...text, goal })} />
          <div className="flex flex-wrap gap-2">
            <Button type="submit" size="sm" aria-disabled={!able}>
              {m.tracks__add()}
            </Button>
            <Button type="button" size="sm" variant="ghost" onClick={close}>
              {m.tracks__cancel()}
            </Button>
          </div>
          {add.isError && (
            <p role="alert" className="text-destructive">
              {whatFailed(add.error, m.targets__saveFailed())}
            </p>
          )}
        </form>
      ) : (
        tracks.length < trackLimits.tracks && (
          <Button type="button" size="sm" variant="outline" onClick={() => setOpen(true)}>
            <Plus />
            {m.tracks__add()}
          </Button>
        )
      )}
    </div>
  )
}
