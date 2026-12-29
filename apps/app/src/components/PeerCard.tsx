import { useId, useState, type ReactNode } from 'react'
import { ExternalLink, Sparkles, ThumbsDown, ThumbsUp } from 'lucide-react'
import type { I18nString } from '@pikku/react'
import { Badge } from '@project/blocks/ui/badge'
import { Button } from '@project/blocks/ui/button'
import { Card } from '@project/blocks/ui/card'
import { Label } from '@project/blocks/ui/label'
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from '@project/blocks/ui/sheet'
import { Textarea } from '@project/blocks/ui/textarea'
import { asI18n, m } from '@/i18n/messages'
import { usePendingEdit } from '@/lib/desktop'
import { useVote, type Profile } from '@/lib/peers'

/** Texts of a profile on one line, without the ones it does not have. */
function Dotted({ texts }: { texts: string[] }) {
  const line = texts.filter(Boolean).join(' · ')
  return asI18n(line)
}

/** One person of a study: the vote, the note, and the profile as it was read. */
export function PeerCard({ studyId, profile }: { studyId: string; profile: Profile }) {
  const { url, name, headline, company, location, vote, readState } = profile
  const change = useVote(studyId, url)
  const votes = [
    { value: 1, Icon: ThumbsUp, label: m.peers__up({ name }) },
    { value: -1, Icon: ThumbsDown, label: m.peers__down({ name }) },
  ] as const
  return (
    <Card variant="panel" className="h-full">
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1 text-sm wrap-anywhere">
          <h4 className="font-semibold">{asI18n(name)}</h4>
          <p>{asI18n(headline)}</p>
          <p className="text-xs text-muted-foreground">
            <Dotted texts={[company, location]} />
          </p>
        </div>
        {votes.map(({ value, Icon, label }) => (
          <Button
            key={value}
            size="icon-sm"
            variant={vote === value ? 'default' : 'outline'}
            aria-label={label}
            title={label}
            aria-pressed={vote === value}
            onClick={() => change.mutate({ vote: vote === value ? 0 : value })}
          >
            <Icon aria-hidden />
          </Button>
        ))}
      </div>
      {readState !== 'read' && (
        <p className="text-xs text-muted-foreground">
          {readState === 'found' ? m.peers__unread() : m.peers__unreadable()}
        </p>
      )}
      <AssistantPick profile={profile} />
      {change.isError && (
        <p role="alert" className="text-sm text-destructive">
          {m.peers__voteFailed()}
        </p>
      )}
      <Note studyId={studyId} profile={profile} />
      <div className="mt-auto flex flex-wrap items-center gap-2">
        {readState === 'read' && <ReadProfile profile={profile} />}
        <Button asChild size="sm" variant="ghost">
          <a href={url} target="_blank" rel="noreferrer" aria-label={m.peers__openFor({ name })}>
            {m.peers__open()}
            <ExternalLink aria-hidden />
          </a>
        </Button>
      </div>
    </Card>
  )
}

/** What the assistant would do with an example, and why. The person's vote counts before it. */
function AssistantPick({ profile: { agentPick, agentComment, vote } }: { profile: Profile }) {
  if (!agentPick) return null
  return (
    <div className="space-y-1 text-sm wrap-anywhere">
      <Badge variant={agentPick === 1 ? 'secondary' : 'outline'}>
        <Sparkles aria-hidden />
        {agentPick === 1 ? m.peers__agentUse() : m.peers__agentLeaveOut()}
      </Badge>
      {agentComment && <p>{asI18n(agentComment)}</p>}
      {vote !== 0 && vote !== agentPick && (
        <p className="text-xs text-muted-foreground">{m.peers__yourVote()}</p>
      )}
    </div>
  )
}

/** Saved when the person leaves the field. A note that could not be saved stays in it. */
function Note({
  studyId,
  profile: { url, name, vote, note },
}: {
  studyId: string
  profile: Profile
}) {
  const id = useId()
  const save = useVote(studyId, url)
  const [draft, edit] = useState<string>()
  usePendingEdit(draft !== undefined && (draft.trim() !== note || save.isPending))
  function submit() {
    if (draft === undefined) return
    const next = draft.trim()
    if (next === note && !save.isError) return edit(undefined)
    save.mutate(
      { vote, note: next },
      // Words typed while it was saved are kept for the next save.
      { onSuccess: () => edit((now) => (now?.trim() === next ? undefined : now)) },
    )
  }
  return (
    <div className="space-y-1">
      <Label htmlFor={id}>
        {m.peers__note()}
        <span className="sr-only">{asI18n(name)}</span>
      </Label>
      <Textarea
        id={id}
        rows={2}
        maxLength={300}
        placeholder={m.peers__notePlaceholder()}
        value={draft ?? note}
        aria-invalid={save.isError}
        onChange={(event) => edit(event.target.value)}
        onBlur={submit}
      />
      {save.isError && (
        <div role="alert" className="text-sm text-destructive">
          {m.peers__voteFailed()}
          <Button size="sm" variant="link" onClick={submit}>
            {m.job__retry()}
          </Button>
        </div>
      )}
    </div>
  )
}

const parts: Record<string, () => I18nString> = {
  headline: () => m.peers__headline(),
  about: () => m.peers__about(),
  experience: () => m.peers__experience(),
  skills: () => m.peers__skills(),
  education: () => m.peers__education(),
}

function ReadProfile({ profile }: { profile: Profile }) {
  const { extras, companySize } = profile
  const facts = [
    companySize && m.peers__size({ size: companySize }),
    extras.featured !== null && (extras.featured ? m.peers__featured() : m.peers__featuredNone()),
    extras.recommendations !== null && m.peers__recommendations({ count: extras.recommendations }),
  ].filter((fact) => !!fact)
  const { name, headline, company, location, about, experience, skills, education } = profile
  const unreadable = profile.unreadable.map((part) => part.trim().toLowerCase())
  const part = (key: 'about' | 'experience' | 'skills' | 'education', content: ReactNode) => (
    <section className="space-y-2">
      <h3 className="font-semibold">{parts[key]()}</h3>
      {content || (
        <p className="text-muted-foreground">
          {unreadable.includes(key) ? m.peers__unreadPart() : m.peers__nothing()}
        </p>
      )}
    </section>
  )
  return (
    <Sheet>
      <SheetTrigger asChild>
        <Button size="sm" variant="outline" aria-label={m.peers__readFor({ name })}>
          {m.peers__read()}
        </Button>
      </SheetTrigger>
      <SheetContent closeLabel={m.peers__close()} className="overflow-y-auto">
        <SheetHeader className="me-6 wrap-anywhere">
          <SheetTitle>{asI18n(name)}</SheetTitle>
          <SheetDescription>{asI18n(headline)}</SheetDescription>
          <p className="text-xs text-muted-foreground">
            <Dotted texts={[company, location]} />
          </p>
        </SheetHeader>
        <div className="space-y-5 px-4 pb-6 text-sm leading-6 wrap-anywhere">
          {unreadable.length > 0 && (
            <p className="rounded-md bg-muted p-3">
              {m.peers__missing({
                parts: unreadable.map((each) => parts[each]?.() ?? each).join(', '),
              })}
            </p>
          )}
          {facts.length > 0 && (
            <ul className="flex flex-wrap gap-2">
              {facts.map((fact) => (
                <li key={String(fact)}>
                  <Badge variant="secondary">{fact}</Badge>
                </li>
              ))}
            </ul>
          )}
          {part('about', about && <p className="whitespace-pre-wrap">{asI18n(about)}</p>)}
          {part(
            'experience',
            experience.length > 0 && (
              <ul className="space-y-4">
                {experience.map((each, index) => (
                  // The list is only read, and two entries can say the same.
                  <li key={index}>
                    <p className="font-medium">
                      <Dotted texts={[each.title, each.company]} />
                    </p>
                    <p className="text-xs text-muted-foreground">
                      <Dotted texts={[each.dates, each.location]} />
                    </p>
                    <p className="whitespace-pre-wrap">{asI18n(each.description)}</p>
                  </li>
                ))}
              </ul>
            ),
          )}
          {part(
            'skills',
            skills.length > 0 && (
              <p>
                <Dotted texts={skills} />
              </p>
            ),
          )}
          {part(
            'education',
            education.length > 0 && (
              <ul className="list-disc space-y-1 ps-5">
                {education.map((each, index) => (
                  <li key={index}>{asI18n(each)}</li>
                ))}
              </ul>
            ),
          )}
        </div>
      </SheetContent>
    </Sheet>
  )
}
