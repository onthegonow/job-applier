import { Plus } from 'lucide-react'
import { useId, useState } from 'react'
import type { I18nString } from '@pikku/react'
import { Button } from '@project/blocks/ui/button'
import { Checkbox } from '@project/blocks/ui/checkbox'
import { Label } from '@project/blocks/ui/label'
import { Textarea } from '@project/blocks/ui/textarea'
import { asI18n, m } from '@/i18n/messages'
import { byField, useAutosave, useTyped } from '@/lib/autosave'
import { desktop } from '@/lib/desktop'
import {
  everyWorkplace,
  onboardingKey,
  readOnboarding,
  useFollowSetup,
  useSearchTargets,
  workplaces,
  type Onboarding,
  type Workplace,
} from '@/lib/onboarding'
import { searchLimits } from '../../../../../packages/functions/src/job-applier/search-targets.schemas'
import { BrowserSetup } from '../BrowserSetup'
import { SaveState } from './SaveState'

const lines = (text: string) =>
  text
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)

type Field = 'locations' | 'keywords' | 'exclude' | 'queries'
type Search = Record<Field, string[]> & { workplaces: Workplace[] }
const savedOf = ({ search }: Onboarding): Search => ({
  locations: search?.locations ?? [],
  keywords: search?.keywords ?? [],
  exclude: search?.exclude ?? [],
  queries: search?.queries ?? [],
  // Every box ticked is no preference.
  workplaces: search?.workplaces.length ? search.workplaces : everyWorkplace,
})

/** Where and how to search. The roles have their own step, so this never changes them. */
function SearchForm(view: Onboarding) {
  const { search, suggested } = view
  const id = useId()
  const targets = useSearchTargets().data
  const follow = useFollowSetup()
  const { now, change, confirm, ...state } = useAutosave<Search, Onboarding>({
    name: 'search-fields',
    queryKey: onboardingKey,
    view,
    read: readOnboarding,
    saved: savedOf,
    merge: byField,
    send: ({ workplaces: chosen, ...fields }, { search: before }) =>
      desktop.post('/onboarding/search/save', {
        ...fields,
        workplaces: chosen.length === everyWorkplace.length ? [] : chosen,
        savedAt: before?.savedAt,
      }),
    onSaved: follow,
    // One place is no job search yet, and setup would take it for one.
    hold: !search,
  })
  const shown = now!
  const put = (field: Field, text: string) => {
    const all = [...new Set(lines(text))]
    const length = field === 'queries' ? searchLimits.query : searchLimits.length
    const count = searchLimits[field]
    if (all.length > count || all.some((line) => line.length > length))
      return m.settings__tooMany({ count, length })
    change((search) => ({ ...search, [field]: all }))
  }
  const typed = useTyped<Field>('search-text', put)
  const area = (name: Field, label: I18nString, hint: I18nString) => {
    const text = typed.text(name, shown[name].join('\n'))
    const there = lines(text).map((line) => line.toLowerCase())
    const problem = typed.problems[name]
    const ideas = (name === 'queries' ? undefined : suggested.ideas?.[name])?.filter(
      ({ text: idea }) => !there.includes(idea.toLowerCase()),
    )
    return (
      <div className="space-y-2">
        <Label htmlFor={id + name}>{label}</Label>
        <Textarea
          id={id + name}
          rows={name === 'queries' ? 2 : 3}
          aria-describedby={id + name + 'hint'}
          aria-invalid={!!problem}
          value={text}
          onChange={(event) => typed.type(name, event.target.value)}
          onBlur={() => typed.leave(name)}
        />
        {problem && (
          <p role="alert" className="text-sm">
            {problem}
          </p>
        )}
        <p id={id + name + 'hint'} className="text-xs text-muted-foreground">
          {hint}
        </p>
        {!!ideas?.length && (
          <div role="group" aria-label={m.setup__ideas()} className="flex flex-wrap gap-2 pt-1">
            {ideas.map(({ text: idea, reason }) => (
              <Button
                key={idea}
                type="button"
                size="sm"
                variant="outline"
                title={asI18n(reason)}
                aria-label={m.settings__addIdea({ text: idea, reason })}
                aria-disabled={there.length >= searchLimits[name]}
                onClick={() => {
                  if (there.length >= searchLimits[name]) return
                  typed.type(name, [...lines(text), idea].join('\n'))
                  typed.leave(name)
                }}
              >
                <Plus aria-hidden />
                {asI18n(idea)}
              </Button>
            ))}
          </div>
        )}
      </div>
    )
  }
  const hasRole = !!targets?.roles.length
  return (
    <div className="space-y-6">
      <div className="grid gap-6 md:grid-cols-2">
        {area('locations', m.setup__locations(), m.setup__locationsHint())}
        <div role="group" aria-labelledby={id + 'places'} className="space-y-3">
          <p id={id + 'places'} className="leading-none font-medium">
            {m.setup__workplaces()}
          </p>
          {everyWorkplace.map((each) => {
            const on = shown.workplaces.includes(each)
            return (
              <Label key={each}>
                <Checkbox
                  checked={on}
                  // One stays ticked: none at all would mean the same as every one.
                  disabled={on && shown.workplaces.length === 1}
                  onCheckedChange={(to) =>
                    change((all) => ({
                      ...all,
                      workplaces: everyWorkplace.filter((one) =>
                        one === each ? to === true : all.workplaces.includes(one),
                      ),
                    }))
                  }
                />
                {workplaces[each]()}
              </Label>
            )
          })}
        </div>
        {area('keywords', m.settings__keywords(), m.setup__keywordsHint())}
        {area('exclude', m.setup__exclude(), m.setup__excludeHint())}
      </div>
      {area('queries', m.setup__queries(), m.setup__queriesHint())}
      <SaveState
        {...state}
        saved={!!search}
        scoring={targets?.scoring}
        first={
          search
            ? undefined
            : {
                note: hasRole ? m.settings__searchUnsaved() : m.settings__rolesFirst(),
                label: m.settings__searchConfirm(),
                run: confirm,
                able: hasRole,
              }
        }
      />
    </div>
  )
}

export function SearchSetting({ browserFirst, ...props }: Onboarding & { browserFirst: boolean }) {
  // The open question comes first. It keeps its place while the person answers it.
  const [open] = useState(props.browser.use === null && props.browser.browser !== null)
  const asks = open || browserFirst
  return (
    <div className="space-y-6 divide-y">
      {asks && (
        <div className="pb-6">
          <BrowserSetup />
        </div>
      )}
      <div className={asks ? '' : 'pb-6'}>
        <SearchForm {...props} />
      </div>
      {!asks && <BrowserSetup />}
    </div>
  )
}
