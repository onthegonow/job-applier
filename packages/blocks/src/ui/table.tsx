import * as React from 'react'
import { cn } from '../lib/utils'

function Table({
  className,
  adjustable,
  scroller,
  ...props
}: React.ComponentProps<'table'> & {
  adjustable?: boolean
  /** The rows scroll in this element, and the headings stay at its top. */
  scroller?: React.Ref<HTMLDivElement>
}) {
  return (
    <div
      ref={scroller}
      data-slot="table-container"
      className={cn(
        'relative w-full',
        scroller ? 'min-h-0 scroll-pt-12 overflow-auto' : 'overflow-x-auto',
      )}
    >
      <table
        data-slot="table"
        className={cn(
          'w-full caption-bottom text-sm',
          scroller &&
            '[&_thead]:sticky [&_thead]:top-0 [&_thead]:z-20 [&_thead]:bg-background [&_thead]:shadow-xs',
          adjustable &&
            'w-(--grid-width) table-fixed border-separate border-spacing-0 [&_thead_th]:bg-secondary [&_thead_th]:text-secondary-foreground [&_thead_th]:border-primary/20 [&_thead_th]:relative [&_thead_th]:w-(--column-width) [&_thead_th]:select-none [&_thead_th]:pe-3 [&_td]:wrap-anywhere [&_td]:overflow-hidden [&_td]:border-b [&_th]:border-b [&_td_a]:max-w-full [&_td_a]:whitespace-normal',
          className,
        )}
        {...props}
      />
    </div>
  )
}

function TableHeader({ className, ...props }: React.ComponentProps<'thead'>) {
  return <thead data-slot="table-header" className={cn('[&_tr]:border-b', className)} {...props} />
}

function TableBody({ className, ...props }: React.ComponentProps<'tbody'>) {
  return (
    <tbody
      data-slot="table-body"
      className={cn('[&_tr:last-child]:border-0', className)}
      {...props}
    />
  )
}

function TableFooter({ className, ...props }: React.ComponentProps<'tfoot'>) {
  return (
    <tfoot
      data-slot="table-footer"
      className={cn('border-t bg-muted/50 font-medium [&>tr]:last:border-b-0', className)}
      {...props}
    />
  )
}

function TableRow({
  className,
  striped,
  ...props
}: React.ComponentProps<'tr'> & { striped?: boolean }) {
  return (
    <tr
      data-slot="table-row"
      className={cn(
        'border-b transition-colors hover:bg-muted/50 has-aria-expanded:bg-muted/50 data-[state=selected]:bg-primary/10 data-[group]:border-t data-[group]:bg-muted/70',
        striped &&
          'even:bg-linear-to-r even:from-primary/10 even:to-primary/5 hover:bg-primary/10 dark:even:from-primary/25 dark:even:to-primary/15',
        className,
      )}
      {...props}
    />
  )
}

function TableHead({ className, ...props }: React.ComponentProps<'th'>) {
  return (
    <th
      data-slot="table-head"
      className={cn(
        'data-[drop]:bg-primary/15 data-[pinned]:sticky! data-[pinned=left]:start-(--pin-offset) data-[pinned=right]:end-(--pin-offset) data-[pinned]:z-10 data-[pinned]:bg-muted',
        'h-10 px-2 text-start align-middle font-medium whitespace-nowrap text-foreground [&:has([role=checkbox])]:pe-0 [&>[role=checkbox]]:translate-y-0.5',
        className,
      )}
      {...props}
    />
  )
}

function TableCell({ className, ...props }: React.ComponentProps<'td'>) {
  return (
    <td
      data-slot="table-cell"
      className={cn(
        'data-[pinned]:sticky data-[pinned=left]:start-(--pin-offset) data-[pinned=right]:end-(--pin-offset) data-[pinned]:z-10 data-[pinned]:bg-background data-[pinned]:shadow-xs',
        'p-2 align-top whitespace-normal [&:has([role=checkbox])]:pe-0 [&>[role=checkbox]]:translate-y-0.5',
        className,
      )}
      {...props}
    />
  )
}

function TableCaption({ className, ...props }: React.ComponentProps<'caption'>) {
  return (
    <caption
      data-slot="table-caption"
      className={cn('mt-4 text-sm text-muted-foreground', className)}
      {...props}
    />
  )
}

export { Table, TableHeader, TableBody, TableFooter, TableHead, TableRow, TableCell, TableCaption }
