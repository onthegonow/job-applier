import { CompanyLink } from '@/components/CompanySheet'
import { useQuery } from '@tanstack/react-query'
import { LockKeyhole, CircleCheck } from 'lucide-react'
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@project/blocks/ui/card'
import { Button } from '@project/blocks/ui/button'
import { m, asI18n } from '@/i18n/messages'
import type { Job } from '@/lib/tracker'
import { readSubmission } from './submitted/submission'
import { SubmittedDocument } from './submitted/SubmittedDocument'

function savedAnswer(value: string | string[]) {
  const text = Array.isArray(value) ? value.join(', ') : value
  return asI18n(text)
}

export function SubmittedView({ job, path }: { job: Job; path: string }) {
  const query = useQuery({
    queryKey: ['submission', job.id],
    queryFn: () => readSubmission(job.id),
  })
  const copy = query.data?.snapshot
  const document =
    path === '/app/resume' ? 'resume' : path === '/app/letters' ? 'letter' : undefined
  if (query.data && document)
    return <SubmittedDocument key={document} job={job} document={document} data={query.data} />
  const title =
    document === 'resume'
      ? m.nav__home()
      : document === 'letter'
        ? m.nav__letters()
        : m.nav__forms()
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
        <div className="sm:hidden">
          <CompanyLink jobId={job.id} />
        </div>
      </CardHeader>
      <CardContent>
        {query.isError ? (
          <Button onClick={() => void query.refetch()}>{m.job__retry()}</Button>
        ) : query.isPending ? (
          m.job__loading()
        ) : !copy ? (
          missing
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
