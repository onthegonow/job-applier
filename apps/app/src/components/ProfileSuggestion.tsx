import { useId } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { Check } from 'lucide-react'
import type { I18nString } from '@pikku/react'
import { Badge } from '@project/blocks/ui/badge'
import { Button } from '@project/blocks/ui/button'
import { Card } from '@project/blocks/ui/card'
import { Label } from '@project/blocks/ui/label'
import { RadioGroup, RadioGroupItem } from '@project/blocks/ui/radio-group'
import { Textarea } from '@project/blocks/ui/textarea'
import { CopyButton } from '@/components/editor/BrowserRequest'
import { SaveState } from '@/components/settings/SaveState'
import { asI18n, m } from '@/i18n/messages'
import { byField, unlike, useAutosave, useTyped } from '@/lib/autosave'
import { desktop } from '@/lib/desktop'
import { detailKey, readStudy, type Detail, type LinkedInSuggestion } from '@/lib/peers'

type Answer = Pick<LinkedInSuggestion, 'choice' | 'ownText'> & { done: boolean }
const own = 'own'

/** Where a recommendation comes from. Votes can change afterwards, so the total is never too low. */
function Sources({
  suggestion: { source, support },
  picks,
}: {
  suggestion: LinkedInSuggestion
  picks: number
}) {
  const research = support
    ? m.peers__fromResearch({ count: support, total: Math.max(picks, support) })
    : m.peers__fromLinkedIn()
  const from: Record<LinkedInSuggestion['source'], I18nString[]> = {
    resume: [m.peers__fromResume()],
    research: [research],
    both: [m.peers__fromResume(), research],
    search: [m.peers__fromSearch()],
    profile: [m.peers__fromProfile()],
  }
  return from[source].map((label) => (
    <Badge key={label} variant="secondary" className="max-w-full whitespace-normal">
      {label}
    </Badge>
  ))
}

/**
 * One recommendation for the person's LinkedIn profile, with the answers to choose from. The
 * recommended one is only marked: nothing is chosen before the person chooses it.
 */
export function ProfileSuggestion({
  studyId,
  suggestion,
  picks,
}: {
  studyId: string
  suggestion: LinkedInSuggestion
  picks: number
}) {
  const id = useId()
  const client = useQueryClient()
  const { text, current, options, recommended } = suggestion
  const queryKey = detailKey(studyId)
  const { now, change, ...saving } = useAutosave<Answer, Detail>({
    name: 'peer-answer:' + suggestion.id,
    queryKey,
    view: client.getQueryData<Detail>(queryKey),
    read: () => readStudy(studyId),
    saved: (view) => {
      const mine = view.suggestions.find((each) => each.id === suggestion.id)
      const { choice, ownText, state } = mine?.target === 'linkedin' ? mine : suggestion
      return { choice, ownText, done: state === 'done' }
    },
    merge: byField,
    send: async (answer, view) => {
      const before = view.suggestions.find((each) => each.id === suggestion.id)
      const { choice, ownText, state } = before?.target === 'linkedin' ? before : suggestion
      const saved = await desktop.post('/peers/decide', {
        id: suggestion.id,
        ...unlike(answer, { choice, ownText, done: state === 'done' }),
      })
      // Another answer may have been saved meanwhile.
      const newest = client.getQueryData<Detail>(queryKey) ?? view
      return {
        ...newest,
        suggestions: newest.suggestions.map((each) => (each.id === saved.id ? saved : each)),
      }
    },
    onSaved: () => void client.invalidateQueries({ queryKey: ['actions'] }),
  })
  const typed = useTyped<'ownText'>('peer-own:' + suggestion.id, (_field, words) => {
    if (words !== now?.ownText) change((answer) => ({ ...answer, ownText: words, done: false }))
    return undefined
  })
  if (!now) return null
  const { choice, done } = now
  const words = typed.text('ownText', now.ownText)
  const chosen = typeof choice === 'number' ? options[choice] : undefined
  const paste = choice === own ? words : chosen?.kind === 'action' ? '' : (chosen?.text ?? '')
  const versions = options.some(({ kind }) => kind === 'linkedin' || kind === 'resume')
  const lead = { linkedin: m.peers__saysLinkedIn(), resume: m.peers__saysResume() }
  return (
    <Card variant="panel">
      <div className="flex flex-wrap items-center gap-2">
        <Sources suggestion={suggestion} picks={picks} />
        {done && (
          <Badge variant="outline" className="ms-auto">
            <Check aria-hidden />
            {m.peers__changed()}
          </Badge>
        )}
      </div>
      <h4 id={id} className="text-sm font-medium wrap-anywhere">
        {asI18n(text)}
      </h4>
      {current && (
        <div className="space-y-1 border-s-2 ps-3 text-sm">
          <p className="text-xs text-muted-foreground">{m.peers__current()}</p>
          <blockquote className="whitespace-pre-wrap wrap-anywhere">{asI18n(current)}</blockquote>
        </div>
      )}
      {recommended === null && versions && (
        <p id={id + 'open'} className="text-sm text-muted-foreground">
          {m.peers__onlyYou()}
        </p>
      )}
      <RadioGroup
        aria-labelledby={id}
        aria-describedby={recommended === null && versions ? id + 'open' : undefined}
        value={choice === null ? '' : String(choice)}
        onValueChange={(value) =>
          change((answer) => ({
            ...answer,
            choice: value === own ? own : Number(value),
            done: false,
          }))
        }
      >
        {options.map((option, i) => (
          // The options of a suggestion never change places.
          <div key={i} className="flex items-start gap-3">
            <RadioGroupItem id={id + i} value={String(i)} className="mt-0.5" />
            <Label
              long
              htmlFor={id + i}
              className="min-w-0 flex-1 flex-wrap whitespace-pre-wrap wrap-anywhere"
            >
              {(option.kind === 'linkedin' || option.kind === 'resume') && (
                <span className="w-full text-xs text-muted-foreground">{lead[option.kind]}</span>
              )}
              <span className="min-w-0">
                {option.kind === 'keep' ? m.peers__keep() : asI18n(option.text)}
              </span>
              {i === recommended && <Badge>{m.targets__recommended()}</Badge>}
            </Label>
          </div>
        ))}
        <div className="flex items-start gap-3">
          <RadioGroupItem id={id + own} value={own} className="mt-0.5" />
          <div className="min-w-0 flex-1 space-y-2">
            <Label long htmlFor={id + own}>
              {m.peers__ownAnswer()}
            </Label>
            {choice === own && (
              <Textarea
                aria-label={m.peers__ownAnswerFor({ text })}
                rows={3}
                maxLength={2600}
                value={words}
                onChange={(event) => typed.type('ownText', event.target.value)}
                onBlur={() => typed.leave('ownText')}
              />
            )}
          </div>
        </div>
      </RadioGroup>
      <div className="flex flex-wrap items-center gap-2">
        {paste.trim() && <CopyButton key={paste} text={paste} label={m.peers__copy()} />}
        {(done ||
          (choice !== null && chosen?.kind !== 'keep' && (choice !== own || !!paste.trim()))) && (
          // Pressing it again takes it back.
          <Button
            size="sm"
            variant={done ? 'default' : 'outline'}
            aria-pressed={done}
            onClick={() => change((answer) => ({ ...answer, done: !answer.done }))}
          >
            {m.peers__done()}
          </Button>
        )}
        {(saving.pending || saving.error || saving.undo) && <SaveState {...saving} saved />}
      </div>
    </Card>
  )
}
