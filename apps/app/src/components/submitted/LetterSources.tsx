import { asI18n, m } from '@/i18n/messages'
import type { Submission } from './submission'

const noteKinds = {
  dictation: m.sent__dictation,
  exclusion: m.sent__exclusion,
  editorial: m.sent__editorial,
}

/** What the writer of the letter was given. */
export function LetterSources({ from }: { from: Submission['review']['letterFrom'] }) {
  return (
    <section className="space-y-4">
      <h3 className="font-semibold">{m.sent__from()}</h3>
      {!from ? (
        <p className="text-muted-foreground">{m.sent__noSources()}</p>
      ) : (
        <>
          {!from.generated && <p className="text-muted-foreground">{m.sent__notesOnly()}</p>}
          {!!from.requirements.length && (
            <div className="space-y-1">
              <h4 className="font-medium">
                {m.sent__requirements({ count: from.requirements.length })}
              </h4>
              <ol className="list-decimal space-y-1 ps-5">
                {from.requirements.map(({ id, text }) => (
                  <li key={id}>{asI18n(text)}</li>
                ))}
              </ol>
            </div>
          )}
          {!!from.sections.length && (
            <div className="space-y-3">
              <h4 className="font-medium">{m.sent__plan()}</h4>
              {from.sections.map(({ key, instruction, criteria, evidence }) => (
                <div key={key} className="space-y-1 border-s-2 ps-3">
                  <h5 className="font-medium">{m[`outline__${key}`]()}</h5>
                  <p className="text-muted-foreground">{asI18n(instruction)}</p>
                  <Lines title={m.outline__criteria()} lines={criteria} />
                  <Lines title={m.outline__proof()} lines={evidence} />
                </div>
              ))}
            </div>
          )}
          <div className="space-y-2">
            <h4 className="font-medium">{m.sent__notes({ count: from.notes.length })}</h4>
            {!from.notes.length && <p className="text-muted-foreground">{m.sent__noNotes()}</p>}
            {from.notes.map(({ kind, body, requirements }, i) => (
              <div key={i} className="space-y-1 rounded-md bg-muted p-2">
                {kind in noteKinds && (
                  <p className="text-xs text-muted-foreground">
                    {noteKinds[kind as keyof typeof noteKinds]()}
                  </p>
                )}
                <p className="whitespace-pre-wrap wrap-anywhere">{asI18n(body)}</p>
                <Lines title={m.outline__criteria()} lines={requirements} />
              </div>
            ))}
          </div>
          <Lines title={m.sent__facts()} lines={from.facts} />
          <Lines title={m.sent__company()} lines={from.company ? [from.company] : []} />
        </>
      )}
    </section>
  )
}

function Lines({ title, lines }: { title: ReturnType<typeof m.sent__facts>; lines: string[] }) {
  if (!lines.length) return null
  return (
    <div>
      <p className="text-xs font-medium">{title}</p>
      <ul className="list-disc space-y-1 ps-5">
        {lines.map((line, i) => (
          <li key={i} className="whitespace-pre-wrap wrap-anywhere">
            {asI18n(line)}
          </li>
        ))}
      </ul>
    </div>
  )
}
