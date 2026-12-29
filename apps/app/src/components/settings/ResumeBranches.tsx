import { useLayoutEffect, useRef } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { FileText, GitBranch } from 'lucide-react'
import { Button } from '@project/blocks/ui/button'
import { Item, ItemActions, ItemContent } from '@project/blocks/ui/item'
import { asI18n, m } from '@/i18n/messages'
import { desktop } from '@/lib/desktop'
import { onboardingKey } from '@/lib/onboarding'
import { whatFailed } from '@/lib/preview'

const read = () => desktop.post('/resume/branches/read', {})
type View = Awaited<ReturnType<typeof read>>
type Branch = View['branches'][number]
const queryKey = ['resume-branches']

/** The branches of each role, in the order they came in. */
const byRole = (branches: Branch[]) =>
  [...new Set(branches.map(({ role }) => role))].map((role) => ({
    role,
    branches: branches.filter((each) => each.role === role),
  }))

/** The résumés by role and industry: those that exist, and those worth making. */
export function ResumeBranches() {
  const client = useQueryClient()
  const root = useRef<HTMLDivElement>(null)
  const focus = useRef<string>(undefined)
  const { data, isError, refetch } = useQuery({ queryKey, queryFn: read, refetchInterval: 5000 })
  const create = useMutation({
    mutationFn: ({ role, industry }: Pick<Branch, 'role' | 'industry'>) =>
      desktop.post('/resume/branches/create', { role, industry }),
    onMutate: () => client.cancelQueries({ queryKey }),
    onSuccess: (view, { role, industry }) => {
      focus.current = role + '\n' + industry
      client.setQueryData<View>(queryKey, view)
      void client.invalidateQueries({ queryKey: onboardingKey })
    },
  })
  // The button goes away once its résumé is made, so the focus moves to that résumé.
  useLayoutEffect(() => {
    const wanted = focus.current
    if (!wanted) return
    for (const element of root.current?.querySelectorAll<HTMLElement>('[data-focus]') ?? [])
      if (element.dataset.focus === wanted) {
        focus.current = undefined
        return element.focus()
      }
  })
  if (!data)
    return isError ? (
      <div role="alert" className="flex flex-wrap items-center gap-2 text-sm">
        {m.branches__unreadable()}
        <Button size="sm" variant="outline" onClick={() => void refetch()}>
          {m.job__retry()}
        </Button>
      </div>
    ) : (
      <p role="status" className="text-sm text-muted-foreground">
        {m.branches__loading()}
      </p>
    )
  const { mains, branches, missing } = data
  const making = create.isPending ? create.variables : undefined
  const made = create.isSuccess ? create.variables : undefined
  return (
    <div ref={root} className="space-y-4">
      <p className="text-sm text-pretty">{m.branches__intro()}</p>
      {!mains.length ? (
        <p className="text-sm text-muted-foreground">{m.branches__noMain()}</p>
      ) : (
        <div className="text-sm">
          <ul aria-label={m.branches__mainList()} className="flex flex-wrap gap-x-4 gap-y-1">
            {mains.map(({ id, displayName }) => (
              <li key={id} className="flex min-w-0 items-center gap-2">
                <FileText aria-hidden className="size-4 shrink-0 text-muted-foreground" />
                <Button asChild size="inline" variant="navigation">
                  <Link to="/app/resume" search={{ jobId: 'main' }}>
                    {asI18n(displayName)}
                  </Link>
                </Button>
              </li>
            ))}
          </ul>
          {missing ? (
            <p className="mt-3 text-muted-foreground">
              {missing === 'roles' ? m.branches__noRoles() : m.branches__noIndustries()}
            </p>
          ) : (
            <ul aria-label={m.branches__roles()} className="ms-2 border-s">
              {byRole(branches).map(({ role, branches: some }) => (
                <li key={role} className="ps-4 pt-4">
                  <h3 className="flex items-center gap-2 font-medium">
                    <GitBranch aria-hidden className="size-4 shrink-0 text-muted-foreground" />
                    <span className="min-w-0 wrap-anywhere">{asI18n(role)}</span>
                  </h3>
                  <ul className="ms-2 mt-1 border-s ps-2">
                    {some.map(({ industry, resume }) => {
                      const busy = making?.role === role && making.industry === industry
                      const pair = { role, industry }
                      return (
                        <Item key={industry} asChild size="line">
                          <li>
                            <ItemContent className="min-w-0">
                              <span className="wrap-anywhere">{asI18n(industry)}</span>
                              {resume && (
                                <span className="text-muted-foreground wrap-anywhere">
                                  {asI18n(resume.displayName)}
                                </span>
                              )}
                            </ItemContent>
                            <ItemActions>
                              {resume ? (
                                <Button asChild size="sm" variant="ghost">
                                  <Link
                                    to="/app/resume"
                                    search={{ jobId: 'main', fork: resume.id }}
                                    data-focus={role + '\n' + industry}
                                    aria-label={m.branches__openFor(pair)}
                                  >
                                    {m.branches__show()}
                                  </Link>
                                </Button>
                              ) : (
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="outline"
                                  aria-label={m.branches__createFor(pair)}
                                  aria-disabled={!!making}
                                  onClick={() => !making && create.mutate(pair)}
                                >
                                  {busy ? m.branches__creating() : m.branches__create()}
                                </Button>
                              )}
                            </ItemActions>
                          </li>
                        </Item>
                      )
                    })}
                  </ul>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      <p role="status" className="sr-only">
        {made && m.branches__created(made)}
      </p>
      {create.isError && (
        <p role="alert" className="text-sm">
          {whatFailed(create.error, m.branches__failed())}
        </p>
      )}
    </div>
  )
}
