import { Link } from '@tanstack/react-router'
import { CircleAlert, LoaderCircle, Timer, TimerOff } from 'lucide-react'
import { useEffect, useState } from 'react'
import { Button } from '@project/blocks/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@project/blocks/ui/tooltip'
import { m } from '@/i18n/messages'
import { useActions } from './ActivityTray'

type Check = NonNullable<ReturnType<typeof useActions>['data']>['checks'][number]

const minute = 60_000
function left(ms: number) {
  const minutes = Math.max(1, Math.ceil(ms / minute))
  const hours = Math.floor(minutes / 60)
  return hours
    ? m.refresh__hoursLeft({ hours, minutes: minutes % 60 })
    : m.refresh__minutesLeft({ minutes })
}
const clock = (at: number, now: number) =>
  new Date(at).toLocaleString([], {
    ...(new Date(at).toDateString() !== new Date(now).toDateString() && {
      weekday: 'short',
    }),
    hour: '2-digit',
    minute: '2-digit',
  })

/** The time in the header. It moves on its own once a minute and asks the server nothing. */
function useMinute() {
  const [now, tick] = useState(() => Date.now())
  useEffect(() => {
    // pikku-allow-timer: Runs in the page, not in a function. The effect clears it.
    const timer = setInterval(() => tick(Date.now()), minute)
    return () => clearInterval(timer)
  }, [])
  return now
}

const order = ['waiting', 'running', 'due', 'scheduled', 'idle', 'off'] as const

/** What one check does, for the line about it in the tooltip. */
function lineOf({ state, reason, at }: Check, now: number) {
  if (state === 'waiting' && reason) {
    const why = m[`refresh__why_${reason}`]()
    return at === null ? why : m.refresh__retry({ why, time: clock(at, now) })
  }
  if (state === 'scheduled' && at !== null) return m.refresh__next({ time: clock(at, now) })
  if (state === 'running') return m.refresh__runningNow()
  if (state === 'idle') return m.refresh__idle()
  return state === 'off' ? m.refresh__offNow() : m.refresh__dueNow()
}

/** Counts down to the next check for replies, or says plainly why there is none now. */
export function CheckClock() {
  const { data, dataUpdatedAt } = useActions()
  const now = Math.max(useMinute(), dataUpdatedAt)
  if (!data?.checks.length) return null
  // A time that has just passed is due, until the server says what became of it.
  const checks = data.checks.map((each) =>
    each.state === 'scheduled' && (each.at ?? 0) <= now ? { ...each, state: 'due' as const } : each,
  )
  const [first] = [...checks].sort((a, b) => order.indexOf(a.state) - order.indexOf(b.state))
  const alike = checks.filter((c) => c.state === first.state && c.reason === first.reason)
  const name =
    alike.length > 1
      ? m.refresh__name_both()
      : first.kind === 'mail'
        ? m.refresh__name_mail()
        : m.refresh__name_linkedin()
  const { state, reason } = first
  const time = left(Math.min(...alike.map((c) => c.at ?? Infinity)) - now)
  const stopped = state === 'off' || state === 'idle'
  const [text, short] =
    state === 'scheduled'
      ? [m.refresh__in({ name, time }), time]
      : state === 'waiting' && reason
        ? [m[`refresh__stop_${reason}`]({ name }), m.refresh__waitingShort()]
        : state === 'running'
          ? [m.refresh__running({ name }), m.refresh__runningShort()]
          : stopped
            ? checks.every((c) => c.state === 'off')
              ? [m.refresh__allOff(), m.refresh__off()]
              : [m.refresh__none(), m.refresh__noneShort()]
            : [m.refresh__due({ name }), m.refresh__dueShort()]
  const Icon =
    state === 'waiting'
      ? CircleAlert
      : state === 'running'
        ? LoaderCircle
        : stopped
          ? TimerOff
          : Timer
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button asChild size="sm" variant="ghost" className="max-sm:hidden">
          <Link to="/app/settings" search={{ focus: 'checks' }} aria-label={text}>
            <Icon
              aria-hidden
              className={`text-muted-foreground ${state === 'running' ? 'motion-safe:animate-spin' : ''}`}
            />
            <span className="text-muted-foreground tabular-nums max-md:hidden xl:hidden">
              {short}
            </span>
            <span className="text-muted-foreground tabular-nums max-xl:hidden">{text}</span>
          </Link>
        </Button>
      </TooltipTrigger>
      <TooltipContent className="max-w-72">
        <div className="space-y-1.5">
          <p>{m.refresh__tooltip()}</p>
          {checks.map((each) => (
            <p key={each.kind} className="tabular-nums">
              {m.refresh__line({
                kind: each.kind === 'mail' ? m.refresh__mailName() : m.refresh__linkedinName(),
                what: lineOf(each, now),
              })}
            </p>
          ))}
        </div>
      </TooltipContent>
    </Tooltip>
  )
}
