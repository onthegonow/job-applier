import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { LoaderCircle } from 'lucide-react'
import { useEffect, useId, useRef, useState } from 'react'
import { Button } from '@project/blocks/ui/button'
import { Checkbox } from '@project/blocks/ui/checkbox'
import { Input } from '@project/blocks/ui/input'
import { Label } from '@project/blocks/ui/label'
import { RadioGroup, RadioGroupItem } from '@project/blocks/ui/radio-group'
import { asI18n, m } from '@/i18n/messages'
import { desktop } from '@/lib/desktop'
import { problem } from '@/lib/preview'
import { workProblem, type Setup } from '@/lib/provider'

const mailKey = ['mail-settings']
/** The choice that turns email checks off. No address is this word, so an empty field never is. */
const off = 'off'

/** The mailboxes the assistant can read. The first look starts by itself once it works. */
function useMailboxes({ assistants, active }: Setup) {
  const client = useQueryClient()
  const key = ['mailboxes', active]
  const list = useQuery({
    queryKey: key,
    queryFn: () => desktop.post('/mail/mailboxes', {}),
    refetchInterval: ({ state }) => (state.data?.state === 'looking' ? 3000 : false),
  })
  const look = useMutation({
    mutationFn: () => desktop.post('/mail/mailboxes/find', {}),
    onMutate: () => client.cancelQueries({ queryKey: key }),
    onSuccess: (data) => client.setQueryData(key, data),
  })
  const assistant = assistants.find(({ id }) => id === list.data?.assistant)
  const ready = assistant?.state === 'ready'
  const asked = useRef<string>(undefined)
  const { mutate } = look
  const due = ready && list.data?.state === 'none' ? assistant.id : undefined
  useEffect(() => {
    if (!due || asked.current === due) return
    asked.current = due
    mutate()
  }, [due, mutate])
  return { list, look, ready, name: assistant?.name ?? m.provider__theAssistant() }
}

/** Which mailbox email checks read. Until the person chose one, no email is checked. */
export function MailSetting({ setup }: { setup: Setup }) {
  const client = useQueryClient()
  const id = useId()
  const saved = useQuery({
    queryKey: mailKey,
    queryFn: () => desktop.post('/editor/mail/settings', {}),
  })
  const { list, look, ready, name } = useMailboxes(setup)
  const [draft, edit] = useState<string>()
  const save = useMutation({
    mutationFn: (change: { mailbox?: string; enabled?: boolean }) =>
      desktop.post('/editor/mail/settings', change),
    onSuccess: (data, { mailbox }) => {
      client.setQueryData(mailKey, data)
      if (mailbox !== undefined) edit(undefined)
      // The tray shows the email check only once a mailbox is set.
      void client.invalidateQueries({ queryKey: ['actions'] })
    },
  })
  if (!saved.data) return saved.isError ? <p role="alert">{m.flow__error()}</p> : null

  const { mailbox: current, enabled } = saved.data
  const { state, mailboxes = [], unnamed = 0, problem: code } = list.data ?? {}
  const looking = state === 'looking' || look.isPending
  // Without a mail tool the assistant gives the task back. For the person that is the same.
  const none =
    (state === 'found' && !mailboxes.length && !unnamed) ||
    (state === 'failed' && code === 'unavailable')
  const failed = state === 'failed' && !none
  const options = [...new Set([...(current ? [current] : []), ...mailboxes])]
  const only = !current && mailboxes.length === 1 && !unnamed ? mailboxes[0] : undefined
  const choice = draft ?? current ?? only
  const types = !looking && (failed || unnamed > 0)
  const typed = draft !== undefined && draft !== off && !options.includes(draft)
  const status = looking
    ? m.provider__mailLooking({ name })
    : none
      ? m.provider__mailNone({ name })
      : failed
        ? (workProblem(code, name) ?? m.provider__mailFailed({ name }))
        : unnamed
          ? m.provider__mailUnnamed({ name })
          : state === 'found' && current && !mailboxes.includes(current)
            ? m.provider__mailOther({ name })
            : !ready && !mailboxes.length
              ? m.provider__mailNotReady({ name })
              : null
  return (
    <section className="space-y-3">
      <h3 id={id} className="font-semibold">
        {m.provider__mailTitle()}
      </h3>
      <p>{m.provider__mailHelp()}</p>
      <p role="status" className="flex items-start gap-2 empty:hidden">
        {looking && (
          <LoaderCircle aria-hidden className="mt-0.5 size-4 shrink-0 motion-safe:animate-spin" />
        )}
        {status}
      </p>
      <form
        className="space-y-3"
        onSubmit={(event) => {
          event.preventDefault()
          if (save.isPending || !choice || choice === current) return
          save.mutate(choice === off ? { mailbox: '', enabled: false } : { mailbox: choice.trim() })
        }}
      >
        {options.length > 0 && (
          <RadioGroup
            aria-labelledby={id}
            value={typed ? '' : (choice ?? '')}
            onValueChange={(value) => edit(value)}
          >
            {options.map((address, i) => (
              <div key={address} className="flex items-center gap-2">
                <RadioGroupItem id={`${id}-${i}`} value={address} />
                <Label htmlFor={`${id}-${i}`} className="min-w-0 break-all">
                  {address === current ? m.provider__mailCurrent({ address }) : asI18n(address)}
                </Label>
              </div>
            ))}
            {current && (
              <div className="flex items-center gap-2">
                <RadioGroupItem id={`${id}-off`} value={off} />
                <Label htmlFor={`${id}-off`}>{m.provider__mailOff()}</Label>
              </div>
            )}
          </RadioGroup>
        )}
        {types && (
          <div className="space-y-1">
            <Label htmlFor={`${id}-typed`}>{m.provider__mailbox()}</Label>
            <Input
              id={`${id}-typed`}
              type="email"
              autoComplete="email"
              value={typed ? draft : ''}
              onChange={(event) => edit(event.target.value || undefined)}
            />
          </div>
        )}
        <div className="flex flex-wrap gap-2">
          {(options.length > 0 || types) && (
            <Button
              type="submit"
              size="sm"
              aria-disabled={save.isPending || !choice || choice === current}
            >
              {choice === off ? m.provider__mailTurnOff() : m.provider__mailUse()}
            </Button>
          )}
          {ready && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              aria-disabled={looking}
              onClick={() => {
                if (!looking) look.mutate()
              }}
            >
              {m.provider__mailLook()}
            </Button>
          )}
        </div>
      </form>
      <Label>
        <Checkbox
          checked={enabled}
          disabled={save.isPending || !current}
          onCheckedChange={(on) => save.mutate({ enabled: on === true })}
        />
        {m.provider__mailAuto()}
      </Label>
      {save.isSuccess && <p role="status">{m.provider__mailSaved()}</p>}
      {save.isError && <p role="alert">{problem(save.error, m.flow__error())}</p>}
      {(look.isError || list.isError) && (
        <p role="alert">{problem(look.error ?? list.error, m.provider__mailFailed({ name }))}</p>
      )}
    </section>
  )
}
