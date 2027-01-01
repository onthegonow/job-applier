import { useMemo } from 'react'
import { useNavigate, useSearch } from '@tanstack/react-router'
import type { ColumnDef } from '@tanstack/react-table'
import type { I18nString } from '@pikku/react'
import { Badge } from '@project/blocks/ui/badge'
import { Button } from '@project/blocks/ui/button'
import { Label } from '@project/blocks/ui/label'
import { NativeSelect, NativeSelectOption } from '@project/blocks/ui/native-select'
import { Sheet } from '@project/blocks/ui/sheet'
import { TablePanel } from '@project/blocks/ui/table'
import { DataTable } from '@/components/DataTable'
import { FindClinics } from '@/components/FindClinics'
import { CompanyFetch } from '@/components/CompanySheet'
import { ClinicStatus, Glp1Badge, HealthProspect } from '@/components/HealthProspect'
import { NotesField, opportunityColumns } from '@/components/OpportunityCells'
import { asI18n, m } from '@/i18n/messages'
import {
  glp1Labels,
  glp1Of,
  glp1Order,
  healthFilter,
  kindLabels,
  kinds,
  useDecide,
  useProspects,
  type HealthFilter,
  type Prospect,
} from '@/lib/health'
import { statusLabel } from '@/lib/status'
import { useView } from '@/lib/views'
import { Status } from '../../../../packages/functions/src/job-applier/application-status'

const matches = (prospect: Prospect, { kind, glp1, status }: HealthFilter) =>
  (!kind || prospect.kind === kind) &&
  (!glp1 || glp1Of(prospect) === glp1) &&
  (!status || prospect.status === status)

/** Outreach to clinics. It is apart from the job search: no clinic is a job or counts as one. */
export function HealthOutreach() {
  const { clinic, ...search } = useSearch({ from: '/app/' })
  const linked = healthFilter(search)
  const [liked, keep] = useView('clinics:filter', (saved) => healthFilter(Object(saved)))
  // A link that names a filter shows that one, and leaves the saved one as it is.
  const { kind, glp1, status } = Object.keys(linked).length ? linked : liked
  const navigate = useNavigate()
  const { data, isError, refetch } = useProspects()
  const go = (change: HealthFilter & { clinic?: string }) =>
    navigate({
      to: '/app',
      search: { tab: 'health', kind, glp1, status, clinic, ...change },
      replace: true,
      // Nothing is lost here: the details save what was typed when they close.
      ignoreBlocker: true,
    })
  const filter = (change: HealthFilter) => {
    keep(healthFilter({ ...liked, ...change }))
    void go(change)
  }
  const all = data?.prospects ?? []
  const rows = useMemo(
    () => (data?.prospects ?? []).filter((each) => matches(each, { kind, glp1, status })),
    [data, kind, glp1, status],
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
    <section aria-label={m.health__title()} className="space-y-4 pt-2">
      <FindClinics open={!all.length} />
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
                  onClick={() => filter({ kind: each })}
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
              onPick={(next) => filter({ glp1: next })}
            />
            <Choice
              id="health-status"
              label={m.flow__status()}
              value={status}
              choices={Status.options.map((each) => [each, statusLabel(each)])}
              onPick={(next) => filter({ status: next })}
            />
          </div>
          <TablePanel>
            <DataTable
              label={m.health__title()}
              adjustable
              remember="clinics"
              fillColumn="notes"
              hidden={['sign']}
              unpaged
              rows={rows}
              columns={columns((domain) => void go({ clinic: domain }))}
              getRowId={({ domain }) => domain}
              initialSorting={[{ id: 'glp1', desc: false }]}
              selectedRow={open}
              onRowSelect={({ domain }) => void go({ clinic: domain })}
              extraFilter={{
                control: null,
                active: !!(kind || glp1 || status),
                reset: () => filter({ kind: undefined, glp1: undefined, status: undefined }),
              }}
            />
          </TablePanel>
        </>
      ) : (
        <div className="max-w-prose space-y-1 rounded-xl border bg-background p-6 text-sm">
          <h2 className="font-semibold">{m.health__empty()}</h2>
          <p className="text-muted-foreground">{m.health__emptyNote()}</p>
        </div>
      )}
      <Sheet open={!!open} onOpenChange={(next) => !next && void go({ clinic: undefined })}>
        {open && (
          <HealthProspect
            key={open.domain}
            prospect={open}
            onGone={() => void go({ clinic: undefined })}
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

function Notes({ prospect }: { prospect: Prospect }) {
  const edit = useDecide(prospect.domain)
  return (
    <NotesField
      row={prospect}
      name={prospect.name}
      edit={edit}
      save={(_, notes) => edit.mutateAsync({ notes })}
    />
  )
}

/** The date as a job’s applied date is stored, on this computer’s calendar. */
const day = (ms: number | null) => (ms === null ? '' : new Date(ms).toLocaleDateString('sv'))

function columns(open: (domain: string) => void): ColumnDef<Prospect>[] {
  const shared = opportunityColumns<Prospect>({
    company: ({ name }) => name,
    companyCell: (prospect) => (
      <div className="space-y-1">
        <CompanyFetch
          of={{ domain: prospect.domain }}
          name={prospect.name}
          info={prospect.companyInfo}
        >
          <Button
            size="cell"
            variant="link"
            aria-haspopup="dialog"
            onClick={() => open(prospect.domain)}
          >
            {asI18n(prospect.name)}
          </Button>
        </CompanyFetch>
        <Flags prospect={prospect} />
      </div>
    ),
    status: ({ status }) => status,
    statusCell: (prospect) => <ClinicStatus prospect={prospect} />,
    location: ({ city }) => city ?? '',
    listing: ({ website, domain }) => ({ url: website, source: domain }),
    applied: ({ contactedAt }) => day(contactedAt),
    notes: ({ notes }) => notes,
    notesCell: (prospect) => <Notes prospect={prospect} />,
  })
  return [
    { ...shared.company, size: 230 },
    {
      id: 'kind',
      size: 150,
      header: m.health__kind(),
      accessorFn: ({ kind }) => (kind ? kindLabels[kind]() : ''),
      cell: ({ row: { original } }) =>
        original.kind && <Badge variant="outline">{kindLabels[original.kind]()}</Badge>,
    },
    {
      id: 'glp1',
      size: 150,
      header: m.health__glp1(),
      accessorFn: (prospect) => glp1Order.indexOf(glp1Of(prospect)),
      enableColumnFilter: false,
      enableGlobalFilter: false,
      cell: ({ row: { original } }) => <Glp1Badge prospect={original} />,
    },
    shared.status,
    shared.location,
    shared.source,
    shared.applied,
    shared.listing,
    shared.notes,
    {
      id: 'sign',
      size: 240,
      header: m.health__sign(),
      accessorFn: ({ sign }) => sign.text ?? '',
      cell: ({ row: { original } }) =>
        original.sign.text && (
          <p className="line-clamp-2 whitespace-normal">{asI18n(original.sign.text)}</p>
        ),
    },
  ]
}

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
