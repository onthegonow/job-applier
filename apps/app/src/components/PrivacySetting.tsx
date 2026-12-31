import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Checkbox } from '@project/blocks/ui/checkbox'
import { Label } from '@project/blocks/ui/label'
import { m } from '@/i18n/messages'
import { byField, useAutosave } from '@/lib/autosave'
import { desktop } from '@/lib/desktop'
import { SaveState } from './settings/SaveState'

const key = ['form-preferences']
const read = () => desktop.post('/forms/preferences', {})
type View = Awaited<ReturnType<typeof read>>
type Choice = Pick<View, 'agreeToPrivacyTerms'>
const savedIn = ({ agreeToPrivacyTerms }: View): Choice => ({ agreeToPrivacyTerms })
export const useFormPreferences = () => useQuery({ queryKey: key, queryFn: read })

/** The person's one yes to every employer's privacy and data storage terms. Off until they give it. */
export function PrivacySetting() {
  const client = useQueryClient()
  const { data } = useFormPreferences()
  const { now, change, ...saving } = useAutosave<Choice, View>({
    name: 'form-preferences',
    queryKey: key,
    view: data,
    read,
    saved: savedIn,
    merge: byField,
    send: (choice) => desktop.post('/forms/preferences', choice),
    // It answers the forms that are open, or takes those answers back.
    onSaved: () => {
      for (const name of [
        'submission',
        'submission-form',
        'submission-questions',
        'submission-answer-history',
        'tracker',
        'actions',
      ])
        void client.invalidateQueries({ queryKey: [name] })
    },
  })
  return (
    <section className="space-y-3">
      <Label>
        <Checkbox
          checked={!!now?.agreeToPrivacyTerms}
          disabled={!now}
          onCheckedChange={(on) => change(() => ({ agreeToPrivacyTerms: on === true }))}
        />
        {m.settings__privacyAgree()}
      </Label>
      <p className="max-w-prose text-muted-foreground">{m.settings__privacyNote()}</p>
      <SaveState {...saving} saved={!!data?.changedAt} />
    </section>
  )
}
