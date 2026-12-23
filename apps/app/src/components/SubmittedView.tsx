import { useQuery } from '@tanstack/react-query'
import { LockKeyhole, CircleCheck } from 'lucide-react'
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@project/blocks/ui/card'
import { Button } from '@project/blocks/ui/button'
import { m, asI18n } from '@/i18n/messages'
import { desktop } from '@/lib/desktop'
import type { Job } from '@/lib/tracker'

function savedAnswer(value: string | string[]) {
  const text = Array.isArray(value) ? value.join(', ') : value
  return asI18n(text)
}

export function SubmittedView({ job, path }: { job: Job; path: string }) {
  const query = useQuery({
    queryKey: ['submission', job.id],
    queryFn: () => desktop.post('/editor/submission', { jobId: job.id }),
  })
  const copy = query.data?.snapshot
  const resume = path === '/app/resume'
  const letter = path === '/app/letters'
  const title = resume ? m.nav__home() : letter ? m.nav__letters() : m.nav__forms()
  const missing = <p className="text-muted-foreground">{m.flow__noSnapshot()}</p>
  return (
    <Card className="mx-auto my-5 max-w-4xl">
      <CardHeader>
        <CardTitle>
          <span className="flex items-center gap-2">
            <LockKeyhole className="size-4" />
            {title}
          </span>
        </CardTitle>
        <CardDescription>
          {job.applied ? m.flow__locked({ date: job.applied }) : m.flow__applied()}
        </CardDescription>
      </CardHeader>
      <CardContent>
        {query.isError ? (
          <Button onClick={() => void query.refetch()}>{m.job__retry()}</Button>
        ) : query.isPending ? (
          m.job__loading()
        ) : !copy ? (
          missing
        ) : resume ? (
          copy.resume ? (
            <iframe
              title={title}
              sandbox=""
              srcDoc={copy.resume}
              className="h-192 max-h-dvh w-full rounded-md border"
            />
          ) : (
            missing
          )
        ) : letter ? (
          copy.letter ? (
            <p className="whitespace-pre-wrap">{asI18n(copy.letter)}</p>
          ) : (
            missing
          )
        ) : !copy.pages.length ? (
          missing
        ) : (
          copy.pages.map((page, index) => (
            <section key={page.formId}>
              <h2 className="font-semibold">{m.flow__pageNumber({ number: index + 1 })}</h2>
              <dl className="divide-y">
                {page.fields.map((field) => (
                  <div className="grid gap-2 py-3 text-sm sm:grid-cols-2" key={field.fieldId}>
                    <dt className="font-medium">
                      {asI18n(field.label)}
                      {field.context && (
                        <p className="text-xs font-normal text-muted-foreground">
                          {asI18n(field.context)}
                        </p>
                      )}
                    </dt>
                    <dd className="space-y-1 whitespace-pre-wrap wrap-anywhere">
                      {field.answer
                        ? savedAnswer(field.answer)
                        : !field.verified
                          ? m.forms__noAnswer()
                          : null}
                      {field.verified && (
                        <span className="flex items-center gap-1 text-xs text-filled">
                          <CircleCheck className="size-4" />
                          {m.forms__filled()}
                        </span>
                      )}
                    </dd>
                  </div>
                ))}
              </dl>
            </section>
          ))
        )}
      </CardContent>
    </Card>
  )
}
