import { useState, type FormEvent } from 'react'
import { Button } from '@project/blocks/ui/button'
import { Input } from '@project/blocks/ui/input'
import { Label } from '@project/blocks/ui/label'
import { asI18n, m } from '@/i18n/messages'
import type { AppUpdate, useAppUpdate } from '@/lib/updates'

type Ask = ReturnType<typeof useAppUpdate>['ask']

const off = {
  preview: () => m.update__off_preview(),
  'no-key': () => m.update__off_key(),
  'not-an-app': () => m.update__off_development(),
  'move-to-applications': () => m.update__off_move(),
}
const problems = {
  offline: () => m.update__problem_offline(),
  'invite-missing': () => m.update__problem_invite_missing(),
  'invite-refused': () => m.update__problem_invite_refused(),
  'invite-not-saved': () => m.update__problem_invite_saved(),
  signature: () => m.update__problem_signature(),
  download: () => m.update__problem_download(),
  busy: () => m.update__problem_busy(),
  stop: () => m.update__problem_stop(),
  port: () => m.update__problem_port(),
  disk: () => m.update__problem_disk(),
  install: () => m.update__problem_install(),
  reinstall: () => m.update__problem_reinstall(),
  'wrong-server': () => m.update__problem_server(),
}

function progress(update: AppUpdate) {
  switch (update.phase) {
    case 'checking':
      return m.update__checking()
    case 'waiting':
      return update.unsaved ? m.update__waiting_unsaved() : m.update__waiting()
    case 'downloading':
      return update.percent === null
        ? m.update__downloading()
        : m.update__downloading_percent({ percent: update.percent })
    case 'stopping':
      return m.update__stopping()
    case 'installing':
      return m.update__installing()
    case 'idle':
      if (update.latest)
        return update.ready
          ? m.update__ready({ version: update.latest })
          : m.update__new({ version: update.latest })
      return update.checkedMs === null || update.problem ? null : m.update__current()
  }
}

/** The whole update screen. It needs the Mac app and no server. */
export function UpdatePanel({
  update,
  ask,
  unsaved = false,
}: {
  update: AppUpdate
  ask: Ask
  unsaved?: boolean
}) {
  const { problem, latest, notes, ready } = update
  const idle = update.phase === 'idle'
  const invite = problem?.startsWith('invite-') ?? false
  if (update.off)
    return (
      <div className="space-y-4">
        <p role="status">{off[update.off]()}</p>
        {update.off === 'move-to-applications' && <ByHand ask={ask} />}
      </div>
    )
  return (
    <div className="space-y-4">
      <p role="status">{progress(update)}</p>
      {idle && problem && (
        <p role="alert" className="text-destructive">
          {problems[problem]()}
        </p>
      )}
      {idle && invite && <Invite ask={ask} />}
      {idle && latest && notes && (
        <div className="space-y-1">
          <h3 className="font-semibold">{m.update__notes()}</h3>
          <p className="whitespace-pre-line">{asI18n(notes)}</p>
        </div>
      )}
      {idle && ready && unsaved && <p>{m.update__save_first()}</p>}
      <div className="flex flex-wrap gap-2">
        {ready && (
          <Button size="sm" disabled={!idle || unsaved} onClick={() => ask(['update_install'])}>
            {m.update__quit_install()}
          </Button>
        )}
        <Button variant="outline" size="sm" disabled={!idle} onClick={() => ask(['update_check'])}>
          {m.update__check()}
        </Button>
        {idle && problem && !invite && problem !== 'offline' && <ByHand ask={ask} />}
      </div>
    </div>
  )
}

function ByHand({ ask }: { ask: Ask }) {
  return (
    <Button variant="ghost" size="sm" onClick={() => ask(['update_by_hand'])}>
      {m.update__by_hand()}
    </Button>
  )
}

function Invite({ ask }: { ask: Ask }) {
  const [code, setCode] = useState('')
  const save = (event: FormEvent) => {
    event.preventDefault()
    ask(['update_invite', { code }])
  }
  return (
    <form onSubmit={save} className="space-y-2">
      <Label htmlFor="invite-code">{m.update__invite()}</Label>
      <div className="flex gap-2">
        <Input
          id="invite-code"
          value={code}
          autoComplete="off"
          spellCheck={false}
          onChange={(event) => setCode(event.target.value)}
        />
        <Button type="submit" disabled={!code.trim()}>
          {m.update__invite_save()}
        </Button>
      </div>
    </form>
  )
}
