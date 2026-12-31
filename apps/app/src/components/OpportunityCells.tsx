import { useEffect, useEffectEvent, useRef, useState, type ReactNode } from 'react'
import type { ColumnDef } from '@tanstack/react-table'
import type { I18nString } from '@pikku/react'
import { Button } from '@project/blocks/ui/button'
import { NativeSelect, NativeSelectOption } from '@project/blocks/ui/native-select'
import { Textarea } from '@project/blocks/ui/textarea'
import { asI18n, m } from '@/i18n/messages'
import { usePendingEdit } from '@/lib/desktop'
import { statusLabel } from '@/lib/status'
import { statusChoices } from '../../../../packages/functions/src/job-applier/application-status'
import { ListingLink } from './ListingLink'

/** The status of a job or a clinic. Once `submitted`, a job cannot go back to before that. */
export function StatusPicker({
  status,
  submitted = false,
  name,
  pending,
  error,
  onPick,
}: {
  status: string
  submitted?: boolean
  name: string
  pending: boolean
  error?: I18nString | false
  onPick: (status: string) => void
}) {
  const { value, choices } = statusChoices(status, submitted)
  return (
    <>
      <NativeSelect
        size="sm"
        aria-label={m.flow__status() + ' ' + name}
        value={value}
        disabled={pending}
        onChange={(event) => onPick(event.target.value)}
      >
        {choices.map((c) => (
          <NativeSelectOption key={c} value={c}>
            {statusLabel(c)}
          </NativeSelectOption>
        ))}
      </NativeSelect>
      {error && <span role="alert">{error}</span>}
    </>
  )
}

/** Notes that save themselves. `save` gets the newest row, so a change made meanwhile still fits. */
export function NotesField<T extends { notes: string }>({
  row,
  name,
  edit,
  save: send,
}: {
  row: T
  name: string
  edit: { isPending: boolean; isError: boolean; reset: () => void }
  save: (row: T, notes: string) => Promise<T>
}) {
  const [draft, setDraft] = useState<string>()
  const latest = useRef<string | undefined>(undefined)
  const saving = useRef(false)
  usePendingEdit(draft !== undefined && (draft !== row.notes || edit.isPending))

  async function save() {
    if (saving.current || latest.current === undefined) return
    saving.current = true
    try {
      // Edits made during a request must use the version returned by that request.
      let current = row
      while (latest.current !== current.notes) current = await send(current, latest.current)
      latest.current = undefined
      setDraft(undefined)
    } catch {
      // Keep the draft in the cell for retry after the list refetches.
    } finally {
      saving.current = false
    }
  }
  const autosave = useEffectEvent(() => void save())
  useEffect(() => {
    if (draft === undefined || edit.isError) return
    const timer = setTimeout(autosave, 400)
    return () => clearTimeout(timer)
  }, [draft, edit.isError])
  return (
    <>
      <Textarea
        variant="cell"
        rows={1}
        maxLength={8000}
        aria-label={m.flow__notesFor({ title: name })}
        placeholder={m.flow__addNote()}
        value={draft ?? row.notes}
        onChange={(e) => {
          if (edit.isError) edit.reset()
          latest.current = e.target.value
          setDraft(e.target.value)
        }}
        onBlur={() => {
          if (!edit.isError) void save()
        }}
        aria-busy={edit.isPending}
        aria-invalid={edit.isError}
      />
      {edit.isError && (
        <div role="alert" className="text-sm text-destructive">
          {m.flow__noteFailed()}
          <Button size="sm" variant="link" onClick={() => void save()}>
            {m.job__retry()}
          </Button>
        </div>
      )}
    </>
  )
}

type Shared = 'company' | 'status' | 'location' | 'source' | 'applied' | 'listing' | 'notes'
/** The columns that every list of opportunities has. Each list puts its own between them. */
export function opportunityColumns<T>(of: {
  company: (row: T) => string
  companyCell: (row: T) => ReactNode
  status: (row: T) => string
  statusCell: (row: T) => ReactNode
  location: (row: T) => string
  /** The page it comes from, and the name of that place. */
  listing: (row: T) => { url: string; source: string }
  applied: (row: T) => string
  notes: (row: T) => string
  notesCell: (row: T) => ReactNode
}): Record<Shared, ColumnDef<T>> {
  return {
    company: {
      id: 'company',
      size: 160,
      minSize: 80,
      header: m.forms__tableCompany(),
      accessorFn: of.company,
      cell: ({ row }) => of.companyCell(row.original),
    },
    status: {
      id: 'status',
      size: 128,
      minSize: 112,
      header: m.flow__status(),
      accessorFn: (row) => statusLabel(of.status(row)),
      cell: ({ row }) => of.statusCell(row.original),
    },
    location: {
      id: 'location',
      size: 103,
      minSize: 84,
      header: m.flow__location(),
      accessorFn: of.location,
    },
    source: {
      id: 'source',
      size: 159,
      minSize: 111,
      header: m.flow__source(),
      accessorFn: (row) => of.listing(row).source,
      cell: ({ row }) => <ListingLink job={of.listing(row.original)} />,
    },
    applied: {
      id: 'applied',
      size: 118,
      minSize: 85,
      header: m.flow__date(),
      accessorFn: of.applied,
      cell: ({ row }) => {
        const date = of.applied(row.original)
        return asI18n(date)
      },
    },
    listing: {
      id: 'listing',
      size: 87,
      minSize: 85,
      header: m.flow__listing(),
      accessorFn: (row) => of.listing(row).url,
      cell: ({ row }) => <ListingLink job={of.listing(row.original)} label={m.flow__listing()} />,
    },
    notes: {
      id: 'notes',
      size: 135,
      minSize: 112,
      header: m.flow__notes(),
      accessorFn: of.notes,
      cell: ({ row }) => of.notesCell(row.original),
    },
  }
}
