import { useMemo } from 'react'
import { useNavigate, useSearch } from '@tanstack/react-router'
import type { ColumnDef } from '@tanstack/react-table'
import type { I18nString } from '@pikku/react'
import { Badge } from '@project/blocks/ui/badge'
import { Button } from '@project/blocks/ui/button'
import { Label } from '@project/blocks/ui/label'
import { NativeSelect, NativeSelectOption } from '@project/blocks/ui/native-select'
import { Sheet } from '@project/blocks/ui/sheet'
import { DataTable } from '@/components/DataTable'
import { FindClinics } from '@/components/FindClinics'
import { Glp1Badge, HealthProspect } from '@/components/HealthProspect'
import { asI18n, m } from '@/i18n/messages'
import {
  glp1Labels,
  glp1Of,
  glp1Order,
  kindLabels,
  kinds,
  stateLabels,
  useProspects,
  type HealthFilter,
  type Prospect,
} from '@/lib/health'

const matches = (prospect: Prospect, { kind, glp1, state }: HealthFilter) =>
  (!kind || prospect.kind === kind) &&
  (!glp1 || glp1Of(prospect) === glp1) &&
  (!state || prospect.state === state)

/** Outreach to clinics. It is apart from the job search: no clinic is a job or counts as one. */
export function HealthOutreach() {
  const { kind, glp1, state, clinic } = useSearch({ from: '/app/outreach' })
  const navigate = useNavigate({ from: '/app/outreach' })
  const { data, isError, refetch } = useProspects()
  const go = (change: HealthFilter & { clinic?: string }) =>
    void navigate({
      search: (before) => ({ ...before, ...change }),
      replace: true,
      // Nothing is lost here: the details save what was typed when they close.
      ignoreBlocker: true,
    })
  const all = data?.prospects ?? []
  const rows = useMemo(
    () => (data?.prospects ?? []).filter((each) => matches(each, { kind, glp1, state })),
    [data, kind, glp1, state],
  )
  const open = all.find(({ domain }) => domain === clinic)
  if (!data)
    return isError ? (
      <div role="alert" className="space-y-3 text-sm">
        <p>{m.health__loadFailed()}</p>
        <Button size="sm" variant="outline" onClick={() => void refetch()}>
          {m.job__retry()}
        </Button>
      </div>
    ) : (
      <p role="status">{m.job__loading()}</p>
    )
  return (
    <section aria-labelledby="health-title" className="space-y-4">
      <header className="space-y-1">
        <h1 id="health-title" className="text-xl font-semibold">
          {m.health__title()}
        </h1>
        <p className="max-w-prose text-sm text-muted-foreground">{m.health__intro()}</p>
      </header>
      <FindClinics />
      {all.length ? (
        <>
          <div role="group" aria-label={m.health__kinds()} className="flex flex-wrap gap-2">
            {[undefined, ...kinds].map((each) => {
              const count = String(all.filter((one) => !each || one.kind === each).length)
              return (
                <Button
                  key={each ?? 'all'}
                  size="sm"
                  variant={each === kind ? 'default' : 'outline'}
                  aria-pressed={each === kind}
                  onClick={() => go({ kind: each })}
                >
                  {each ? kindLabels[each]() : m.health__all()}
                  <span className="tabular-nums opacity-70">{asI18n(count)}</span>
                </Button>
              )
            })}
          </div>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <Choice
              id="health-glp1"
              label={m.health__glp1()}
              value={glp1}
              choices={glp1Order.map((each) => [each, glp1Labels[each]()])}
              onPick={(next) => go({ glp1: next })}
            />
            <Choice
              id="health-state"
              label={m.health__state()}
              value={state}
              choices={Object.entries(stateLabels).map(([each, label]) => [
                each as Prospect['state'],
                label(),
              ])}
              onPick={(next) => go({ state: next })}
            />
          </div>
          <div className="rounded-xl border bg-background p-3 shadow-sm">
            <DataTable
              label={m.health__title()}
              remember="health"
              unpaged
              rows={rows}
              columns={columns((domain) => go({ clinic: domain }))}
              getRowId={({ domain }) => domain}
              initialSorting={[{ id: 'glp1', desc: false }]}
              selectedRow={open}
              onRowSelect={({ domain }) => go({ clinic: domain })}
              extraFilter={{
                control: null,
                active: !!(kind || glp1 || state),
                reset: () => go({ kind: undefined, glp1: undefined, state: undefined }),
              }}
            />
          </div>
        </>
      ) : (
        <div className="max-w-prose space-y-1 rounded-xl border bg-background p-6 text-sm">
          <h2 className="font-semibold">{m.health__empty()}</h2>
          <p className="text-muted-foreground">{m.health__emptyNote()}</p>
        </div>
      )}
      <Sheet open={!!open} onOpenChange={(next) => !next && go({ clinic: undefined })}>
        {open && (
          <HealthProspect
            key={open.domain}
            prospect={open}
            onGone={() => go({ clinic: undefined })}
          />
        )}
      </Sheet>
    </section>
  )
}

function Choice<T extends string>({
  id,
  label,
  value,
  choices,
  onPick,
}: {
  id: string
  label: I18nString
  value: T | undefined
  choices: [value: T, label: I18nString][]
  onPick: (next: T | undefined) => void
}) {
  return (
    <div className="flex items-center gap-2">
      <Label htmlFor={id}>{label}</Label>
      <NativeSelect
        id={id}
        size="sm"
        value={value ?? ''}
        onChange={({ currentTarget }) =>
          onPick(choices.find(([each]) => each === currentTarget.value)?.[0])
        }
      >
        <NativeSelectOption value="">{m.health__any()}</NativeSelectOption>
        {choices.map(([each, name]) => (
          <NativeSelectOption key={each} value={each}>
            {name}
          </NativeSelectOption>
        ))}
      </NativeSelect>
    </div>
  )
}

const columns = (open: (domain: string) => void): ColumnDef<Prospect>[] => [
  {
    id: 'name',
    header: m.health__clinic(),
    accessorFn: ({ name, domain }) => `${name} ${domain}`,
    cell: ({ row: { original: prospect } }) => (
      <div className="min-w-44 space-y-1">
        <Button
          size="cell"
          variant="link"
          aria-haspopup="dialog"
          onClick={() => open(prospect.domain)}
        >
          {asI18n(prospect.name)}
        </Button>
        <p className="text-xs text-muted-foreground">{asI18n(prospect.domain)}</p>
        <Flags prospect={prospect} />
      </div>
    ),
  },
  {
    id: 'kind',
    header: m.health__kind(),
    accessorFn: ({ kind }) => (kind ? kindLabels[kind]() : ''),
    cell: ({ row: { original } }) =>
      original.kind && <Badge variant="outline">{kindLabels[original.kind]()}</Badge>,
  },
  {
    id: 'glp1',
    header: m.health__glp1(),
    accessorFn: (prospect) => glp1Order.indexOf(glp1Of(prospect)),
    enableColumnFilter: false,
    enableGlobalFilter: false,
    cell: ({ row: { original } }) => <Glp1Badge prospect={original} />,
  },
  {
    id: 'city',
    header: m.health__city(),
    accessorFn: ({ city }) => city ?? '',
  },
  {
    id: 'sign',
    header: m.health__sign(),
    accessorFn: ({ sign }) => sign.text ?? '',
    cell: ({ row: { original } }) =>
      original.sign.text && (
        <p className="line-clamp-2 min-w-48 whitespace-normal">{asI18n(original.sign.text)}</p>
      ),
  },
  {
    id: 'state',
    header: m.health__state(),
    accessorFn: ({ state }) => stateLabels[state](),
  },
]

/** What to know before opening it. The details say more. */
function Flags({ prospect: { doNotContact, known, homeopathy } }: { prospect: Prospect }) {
  const flags = [
    doNotContact && m.health__doNotContact(),
    known && m.health__knownShort(),
    homeopathy.status === 'found' && m.health__homeopathyFoundShort(),
    homeopathy.status === 'hold' && m.health__homeopathyHoldShort(),
  ].filter((flag) => flag !== false && flag !== null)
  if (!flags.length) return null
  return (
    <div className="flex flex-wrap gap-1">
      {flags.map((flag) => (
        <Badge key={flag} variant="score-low">
          {flag}
        </Badge>
      ))}
    </div>
  )
}
