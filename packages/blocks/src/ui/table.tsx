import * as React from 'react'
import { cn } from '../lib/utils'

/**
 * The layout of a page that is about one table. On a large enough screen the page is as high as the
 * window and everything from here down to the table shares that height, so only the rows scroll. On
 * a small one, or while columns are chosen, the page scrolls too.
 */
function TablePage({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div
      data-slot="table-page"
      className={cn(
        'flex flex-col gap-5 pt-5 not-print:[&_*:has([data-slot=table-container])]:flex not-print:[&_*:has([data-slot=table-container])]:min-h-0 not-print:[&_*:has([data-slot=table-container])]:flex-col [@media_screen_and_(width>=48rem)_and_(height>=40rem)]:has-[[data-slot=table-container]]:not-has-[[data-table-columns]]:h-full',
        className,
      )}
      {...props}
    />
  )
}

/** The frame around the table of a `TablePage`. Notices above it never squeeze out all its rows. */
function TablePanel({
  className,
  flush,
  ...props
}: React.ComponentProps<'div'> & {
  /** The table itself fills the frame, up to its edges. */
  flush?: boolean
}) {
  return (
    <div
      data-slot="table-panel"
      className={cn(
        'flex min-w-0 flex-col gap-3 rounded-xl border bg-background p-3 shadow-sm has-[tr:nth-child(8)]:min-h-96!',
        flush && 'overflow-hidden p-0',
        className,
      )}
      {...props}
    />
  )
}

/**
 * The headings stay while the rows scroll below them. The table is as high as its rows, and at most
 * as high as its parent leaves or, in a page that scrolls, as the window below the navigation.
 */
function Table({
  className,
  adjustable,
  scroller,
  ...props
}: React.ComponentProps<'table'> & {
  adjustable?: boolean
  /** The element that the rows scroll in. */
  scroller?: React.Ref<HTMLDivElement>
}) {
  return (
    <div
      ref={scroller}
      data-slot="table-container"
      className="relative isolate max-h-table min-h-0 w-full scroll-pt-12 overflow-auto has-[thead_[data-slot=input]]:scroll-pt-24 print:max-h-none print:overflow-visible"
    >
      <table
        data-slot="table"
        className={cn(
          'w-full caption-bottom text-sm',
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
  return (
    <thead
      data-slot="table-header"
      className={cn(
        'sticky -top-px z-20 bg-background shadow-xs print:static [&_tr]:border-b',
        className,
      )}
      {...props}
    />
  )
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

export {
  Table,
  TablePage,
  TablePanel,
  TableHeader,
  TableBody,
  TableFooter,
  TableHead,
  TableRow,
  TableCell,
  TableCaption,
}
