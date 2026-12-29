import { Badge } from '@project/blocks/ui/badge'
import { Card } from '@project/blocks/ui/card'
import { Disclosure } from '@/components/Disclosure'
import type { Requirement } from '@/components/editor/Requirements'
import { asI18n, m } from '@/i18n/messages'
import { localTime } from '@/lib/provider'
import { reasons } from '@/plate/reasons'
import type { SavedComment, Submission } from './submission'

const badges = {
  open: 'outline',
  accepted: 'score-high',
  rejected: 'score-low',
  replaced: 'secondary',
  unknown: 'secondary',
} as const

/** What was said and decided about a document, open first and then the newest decision. */
export function SavedComments({
  comments: { open, history },
  requirements,
}: {
  comments: Submission['review']['comments']['resume']
  requirements: Requirement[]
}) {
  return (
    <>
      <section className="space-y-3">
        <h3 className="font-semibold">{m.sent__open({ count: open.length })}</h3>
        {!open.length && <p className="text-muted-foreground">{m.sent__noOpen()}</p>}
        {open.map((each) => (
          <Entry key={each.id} comment={each} requirements={requirements} />
        ))}
      </section>
      <section className="space-y-3">
        <h3 className="font-semibold">{m.sent__history({ count: history.length })}</h3>
        <p className="text-xs text-muted-foreground">
          {history.length ? m.sent__limits() : m.sent__noHistory()}
        </p>
        {history.map((each) => (
          <Entry key={each.id} comment={each} requirements={requirements} />
        ))}
      </section>
    </>
  )
}

function Entry({ comment, requirements }: { comment: SavedComment; requirements: Requirement[] }) {
  const { kind, state, undone, quote, before, after, reason, rejectReason, replies, atMs } = comment
  const when = localTime(atMs ?? 0)
  const linked = requirements.filter(({ id }) => comment.requirementIds.includes(id))
  const texts = (
    <div className="space-y-1 whitespace-pre-wrap wrap-anywhere">
      {before && (
        <p>
          <span className="sr-only">{m.sent__before()}</span>
          <del className="bg-score-low text-score-ink">{asI18n(before)}</del>
        </p>
      )}
      {after && (
        <p>
          <span className="sr-only">{m.sent__after()}</span>
          <ins className="bg-score-high text-score-ink">{asI18n(after)}</ins>
        </p>
      )}
    </div>
  )
  return (
    <Card variant="panel">
      <div className="flex flex-wrap items-center gap-2">
        <span className="me-auto font-medium">{m[`sent__${kind}`]()}</span>
        <Badge variant={badges[state]}>
          {state === 'open' ? m.sent__stillOpen() : m[`sent__${state}`]()}
        </Badge>
      </div>
      {state !== 'open' && kind !== 'comment' && (
        <p className="text-xs text-muted-foreground">
          {atMs ? asI18n(when) : m.sent__noTime()}
          {undone && <span className="block">{m.sent__undone()}</span>}
        </p>
      )}
      {quote && (
        <blockquote className="border-s-2 ps-2 text-muted-foreground">{asI18n(quote)}</blockquote>
      )}
      {kind === 'letter' ? <Disclosure label={m.sent__texts()}>{texts}</Disclosure> : texts}
      {reason && <p>{asI18n(reason)}</p>}
      {rejectReason && (
        <p className="text-xs text-muted-foreground">
          {m.lab__because({ reason: reasons[rejectReason]() })}
        </p>
      )}
      {!!linked.length && (
        <p className="flex flex-wrap gap-1">
          {linked.map(({ id, number, text }) => (
            <span key={id} title={asI18n(text)} className="rounded bg-muted px-1.5 py-0.5 text-xs">
              {m.changes__requirement({ number })}
            </span>
          ))}
        </p>
      )}
      {replies.map((reply, i) => (
        <div key={i} className="rounded-md bg-muted p-2">
          <p className="whitespace-pre-wrap wrap-anywhere">{asI18n(reply.text)}</p>
          <p className="text-xs text-muted-foreground">
            {reply.atMs ? m.sent__you({ when: localTime(reply.atMs) }) : m.sent__youNoTime()}
          </p>
        </div>
      ))}
    </Card>
  )
}
