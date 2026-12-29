import { Plus } from 'lucide-react'
import { useId, useState } from 'react'
import type { I18nString } from '@pikku/react'
import { Button } from '@project/blocks/ui/button'
import { Checkbox } from '@project/blocks/ui/checkbox'
import { Label } from '@project/blocks/ui/label'
import { Textarea } from '@project/blocks/ui/textarea'
import { asI18n, m } from '@/i18n/messages'
import { useDraft } from '@/lib/draft'
import {
  everyWorkplace,
  useSaveSearch,
  workplaces,
  type Onboarding,
  type Workplace,
} from '@/lib/onboarding'
import { whatFailed } from '@/lib/preview'
import { BrowserSetup } from '../BrowserSetup'

const lines = (text: string) =>
  text
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)

type Field = 'locations' | 'keywords' | 'exclude' | 'queries'
type Written = Record<Field, string> & { workplaces: Workplace[] }
const written = (search: Onboarding['search']): Written => ({
  locations: search?.locations.join('\n') ?? '',
  keywords: search?.keywords.join('\n') ?? '',
  exclude: search?.exclude.join('\n') ?? '',
  queries: search?.queries.join('\n') ?? '',
  workplaces: search?.workplaces.length ? search.workplaces : everyWorkplace,
})

/** Where and how to search. The roles have their own step, so this never changes them. */
function SearchForm({ search, suggested }: Pick<Onboarding, 'search' | 'suggested'>) {
  const id = useId()
  const { draft, edit, saved } = useDraft<Written>('search')
  const save = useSaveSearch()
  const shown = { ...written(search), ...draft }
  const area = (name: Field, label: I18nString, hint: I18nString) => {
    const there = lines(shown[name]).map((line) => line.toLowerCase())
    const ideas = (name === 'queries' ? undefined : suggested.ideas?.[name])?.filter(
      ({ text }) => !there.includes(text.toLowerCase()),
    )
    return (
      <div className="space-y-2">
        <Label htmlFor={id + name}>{label}</Label>
        <Textarea
          id={id + name}
          rows={name === 'queries' ? 2 : 3}
          aria-describedby={id + name + 'hint'}
          value={shown[name]}
          onChange={(event) => edit({ [name]: event.target.value })}
        />
        <p id={id + name + 'hint'} className="text-xs text-muted-foreground">
          {hint}
        </p>
        {!!ideas?.length && (
          <div role="group" aria-label={m.setup__ideas()} className="flex flex-wrap gap-2 pt-1">
            {ideas.map(({ text, reason }) => (
              <Button
                key={text}
                type="button"
                size="sm"
                variant="outline"
                title={asI18n(reason)}
                aria-label={m.settings__addIdea({ text, reason })}
                onClick={() => edit({ [name]: [...lines(shown[name]), text].join('\n') })}
              >
                <Plus aria-hidden />
                {asI18n(text)}
              </Button>
            ))}
          </div>
        )}
      </div>
    )
  }
  const ready = !!draft && !save.isPending && !!search
  return (
    <form
      className="space-y-6"
      onSubmit={(event) => {
        event.preventDefault()
        if (!ready) return
        save.mutate(
          {
            locations: lines(shown.locations),
            keywords: lines(shown.keywords),
            exclude: lines(shown.exclude),
            queries: lines(shown.queries),
            // Every box ticked is no preference.
            workplaces:
              shown.workplaces.length === everyWorkplace.length ? [] : [...shown.workplaces],
          },
          { onSuccess: () => saved(shown) },
        )
      }}
    >
      <div className="grid gap-6 md:grid-cols-2">
        {area('locations', m.setup__locations(), m.setup__locationsHint())}
        <div role="group" aria-labelledby={id + 'places'} className="space-y-3">
          <p id={id + 'places'} className="leading-none font-medium">
            {m.setup__workplaces()}
          </p>
          {everyWorkplace.map((each) => (
            <Label key={each}>
              <Checkbox
                checked={shown.workplaces.includes(each)}
                onCheckedChange={(on) =>
                  edit({
                    workplaces: everyWorkplace.filter((one) =>
                      one === each ? on === true : shown.workplaces.includes(one),
                    ),
                  })
                }
              />
              {workplaces[each]()}
            </Label>
          ))}
        </div>
        {area('keywords', m.settings__keywords(), m.setup__keywordsHint())}
        {area('exclude', m.setup__exclude(), m.setup__excludeHint())}
      </div>
      {area('queries', m.setup__queries(), m.setup__queriesHint())}
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" size="sm" aria-disabled={!ready}>
          {m.setup__searchSave()}
        </Button>
        {!search && <p className="text-muted-foreground">{m.settings__rolesFirst()}</p>}
        {save.isSuccess && !draft && <p role="status">{m.setup__saved()}</p>}
      </div>
      {save.isError && (
        <p role="alert" className="text-destructive">
          {whatFailed(save.error, m.setup__failed())}
        </p>
      )}
    </form>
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
