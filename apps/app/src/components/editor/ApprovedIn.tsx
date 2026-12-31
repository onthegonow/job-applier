// Where the person approved a line, and that document as it was then, open at the line.
import { useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Button } from '@project/blocks/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@project/blocks/ui/dialog'
import { Popover, PopoverContent, PopoverTrigger } from '@project/blocks/ui/popover'
import { asI18n, m } from '@/i18n/messages'
import { desktop } from '@/lib/desktop'
import { paint } from '@/lib/passages'
import { Paper } from './Paper'

const read = (approvalId: number) =>
  desktop.post('/editor/approved-line', { approvalId, whole: true })
type View = Awaited<ReturnType<typeof read>>
export type Use = View['uses'][number]
type Approval = Use['approvals'][number]

const day = (atMs: number) => {
  const date = new Date(atMs)
  const year = date.getFullYear() === new Date().getFullYear() ? undefined : ('numeric' as const)
  return date.toLocaleDateString([], { day: 'numeric', month: 'short', ...(year && { year }) })
}
const how = ({ how, atMs }: Pick<Approval, 'how' | 'atMs'>) =>
  atMs ? m[`approved__${how}On`]({ date: day(atMs) }) : m[`approved__${how}`]()
/** One application, with everything that happened to the line in it. */
export const useText = ({ job, approvals }: Use) =>
  [job.name, approvals.map(how).join(', ')].join(' · ')

/** The newest place, and all the others behind a button. */
export function ApprovedIn({ uses }: { uses: Use[] }) {
  const [shown, show] = useState<number>()
  const [listed, list] = useState(false)
  const opener = useRef<HTMLButtonElement>(null)
  const same = uses.filter(({ adapted }) => adapted === null)
  const adapted = uses.filter(({ adapted }) => adapted !== null)
  const more = [
    ...(same.length > 1 ? [m.approved__more({ count: same.length - 1 })] : []),
    ...(adapted.length ? [m.approved__adapted({ count: adapted.length })] : []),
  ].join(', ')
  const place = (use: Use) => {
    // From before the app kept where a line was approved.
    const text = useText(use)
    const known = use.approvals.find((each) => each.how !== 'earlier')
    return known ? (
      <Button
        size="cell"
        variant="link"
        onClick={(event) => {
          if (!listed) opener.current = event.currentTarget
          list(false)
          show(known.id)
        }}
      >
        {asI18n(text)}
      </Button>
    ) : (
      <span className="text-muted-foreground">{asI18n(text)}</span>
    )
  }
  return (
    <div className="space-y-1">
      {same[0] && place(same[0])}
      {more && (
        <Popover open={listed} onOpenChange={list}>
          <PopoverTrigger asChild>
            <Button
              size="inline"
              variant="link"
              onClick={(event) => {
                opener.current = event.currentTarget
              }}
            >
              {asI18n(more)}
            </Button>
          </PopoverTrigger>
          <PopoverContent align="start">
            <div className="grid max-h-80 gap-3 overflow-auto text-sm">
              {[
                { title: m.approved__same({ count: same.length }), all: same },
                { title: m.approved__adaptedTitle({ count: adapted.length }), all: adapted },
              ].map(
                ({ title, all }) =>
                  all.length > 0 && (
                    <section key={title} className="space-y-1">
                      <h3 className="font-medium">{title}</h3>
                      <ul className="space-y-2">
                        {all.map((use) => (
                          <li key={use.job.id + use.region + use.adapted}>
                            {place(use)}
                            {use.adapted && (
                              <p className="text-xs text-muted-foreground">{asI18n(use.adapted)}</p>
                            )}
                          </li>
                        ))}
                      </ul>
                    </section>
                  ),
              )}
            </div>
          </PopoverContent>
        </Popover>
      )}
      <Dialog open={shown !== undefined} onOpenChange={(open) => !open && show(undefined)}>
        <DialogContent
          className="max-w-3xl"
          closeLabel={m.job__close()}
          onCloseAutoFocus={(event) => {
            event.preventDefault()
            opener.current?.focus()
          }}
        >
          {shown !== undefined && <Approved approvalId={shown} />}
        </DialogContent>
      </Dialog>
    </div>
  )
}

/** One approval behind a link, for a place that names a single one. */
export function ApprovedLink({ approvalId, children }: { approvalId: number; children: string }) {
  const [open, show] = useState(false)
  return (
    <>
      <Button size="inline" variant="link" onClick={() => show(true)}>
        {asI18n(children)}
      </Button>
      <Dialog open={open} onOpenChange={show}>
        <DialogContent className="max-w-3xl" closeLabel={m.job__close()}>
          {open && <Approved approvalId={approvalId} />}
        </DialogContent>
      </Dialog>
    </>
  )
}

function Approved({ approvalId }: { approvalId: number }) {
  const { data, isError, refetch } = useQuery({
    queryKey: ['approved-line', approvalId],
    queryFn: () => read(approvalId),
    retry: false,
  })
  return (
    <>
      <DialogHeader>
        <DialogTitle>{data ? asI18n(data.job.name) : m.responses__job()}</DialogTitle>
        <DialogDescription>
          {data &&
            [
              {
                letter: m.job__letter(),
                resume: m.nav__home(),
                message: m.flow__message(),
              }[data.document],
              how(data),
            ].join(' · ')}
        </DialogDescription>
      </DialogHeader>
      {isError ? (
        <Button variant="outline" onClick={() => void refetch()}>
          {m.job__retry()}
        </Button>
      ) : !data ? (
        <p>{m.job__loading()}</p>
      ) : (
        <Then {...data} />
      )}
    </>
  )
}

function Then({ document, content, text, field, message }: View) {
  if (document === 'message')
    return (
      <div className="space-y-4 text-sm">
        <p
          ref={(root) =>
            root
              ? paint(
                  root,
                  text,
                  (message?.specific ?? []).map((quote) => ({
                    quote,
                    start: text.indexOf(quote),
                  })),
                  true,
                )
              : undefined
          }
          className="whitespace-pre-wrap rounded-md border p-4 leading-relaxed"
        >
          {text}
        </p>
        {message?.draft && (
          <section className="space-y-1">
            <h3 className="font-medium">{m.messages__draft()}</h3>
            <p className="whitespace-pre-wrap text-muted-foreground">{asI18n(message.draft)}</p>
          </section>
        )}
      </div>
    )
  if (!content)
    return (
      <div className="space-y-3 text-sm">
        <blockquote className="border-s-2 ps-3">{asI18n(text)}</blockquote>
        <p className="text-muted-foreground">{m.approved__unknown()}</p>
      </div>
    )
  if (document === 'letter')
    return (
      <div data-letter-scroll className="h-96 overflow-auto rounded-md border p-6">
        <div
          ref={(root) =>
            root
              ? paint(root, content, [{ quote: text, start: content.indexOf(text) }], true)
              : undefined
          }
          className="whitespace-pre-wrap text-base leading-relaxed"
        >
          {content}
        </div>
      </div>
    )
  return (
    <div className="relative h-96 overflow-hidden rounded-md border">
      <Paper
        html={content}
        title={m.nav__home()}
        onFit={(doc, page) => {
          const line = page.querySelector<HTMLElement>('[data-field="' + CSS.escape(field) + '"]')
          if (!line) {
            const all = page.innerText
            paint(page, all, [{ quote: text, start: all.indexOf(text) }], true)
            return
          }
          const colors = getComputedStyle(globalThis.document.documentElement)
          line.style.backgroundColor = colors.getPropertyValue('--color-score-fair')
          line.style.color = colors.getPropertyValue('--color-score-ink')
          doc.defaultView?.scrollTo(
            0,
            line.getBoundingClientRect().top + doc.defaultView.scrollY - 160,
          )
        }}
      />
    </div>
  )
}
