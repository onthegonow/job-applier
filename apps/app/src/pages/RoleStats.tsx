import { useMemo } from 'react'
import {
  BriefcaseBusiness,
  CalendarDays,
  MapPin,
  MessagesSquare,
  Monitor,
  Wallet,
  type LucideIcon,
} from 'lucide-react'
import { Button } from '@project/blocks/ui/button'
import { NativeSelect, NativeSelectOption } from '@project/blocks/ui/native-select'
import { Card, CardContent, CardHeader, CardTitle } from '@project/blocks/ui/card'
import { cn } from '@project/blocks/lib/utils'
import { asI18n, m } from '@/i18n/messages'
import { useOnboarding } from '@/lib/onboarding'
import { classify, otherRole, summarize } from '@/lib/role-stats'
import type { Job } from '@/lib/tracker'
import { useViewText } from '@/lib/views'

type Summary = ReturnType<typeof summarize>
const percentFormat = new Intl.NumberFormat('en', { style: 'percent' })
function percent(part: number, total: number) {
  if (!total) return m.stats__none()
  const formatted = percentFormat.format(part / total)
  return asI18n(formatted)
}
function weekLabel(start: number) {
  const formatted = date.format(start)
  return asI18n(formatted)
}
const number = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 2 })
const date = new Intl.DateTimeFormat('en', { month: 'short', day: 'numeric', timeZone: 'UTC' })
const compact = (n: number) => number.format(n)
const marketName = (market: string) =>
  market === 'sf-bay-area' ? m.stats__bayArea() : market ? asI18n(market) : m.stats__unknown()
const roleName = (role: string) => (role === otherRole ? m.stats__other() : asI18n(role))
const tones = {
  remote: 'bg-chart-5',
  hybrid: 'bg-score-good',
  onsite: 'bg-chart-1',
  officeDays: 'bg-score-fair',
  unknown: 'bg-muted-foreground/30',
}

function Metric({
  icon: Icon,
  label,
  value,
  caption,
  tone,
}: {
  icon: LucideIcon
  label: ReturnType<typeof m.stats__total>
  value: number | string
  caption: string
  tone: string
}) {
  return (
    <div className="space-y-1">
      <div className="flex items-center gap-2 text-sm font-medium">
        <span
          className={cn(
            'inline-flex size-7 shrink-0 items-center justify-center rounded-lg text-score-ink',
            tone,
          )}
        >
          <Icon className="size-4" aria-hidden />
        </span>
        {label}
      </div>
      <div className="text-3xl font-semibold tracking-tight">{value}</div>
      <p className="text-xs text-muted-foreground">{caption}</p>
    </div>
  )
}

function PayBands({ bands }: Pick<Summary, 'bands'>) {
  const currencies = [...new Set(bands.map((b) => b.currency))]
  return (
    <Card>
      <CardHeader>
        <CardTitle>{m.stats__salary()}</CardTitle>
      </CardHeader>
      <CardContent>
        {!bands.length ? (
          <p className="text-sm text-muted-foreground">{m.stats__noPay()}</p>
        ) : (
          <div className="space-y-4">
            {currencies.map((currency) => {
              const rows = bands.filter((b) => b.currency === currency)
              const max = Math.ceil(Math.max(...rows.map((b) => b.high)) / 50000) * 50000
              return (
                <div key={currency} className="space-y-3">
                  <div className="flex items-center gap-3 text-xs font-medium text-muted-foreground">
                    {m.stats__payScale({ currency, max: compact(max) })}
                    <span className="h-px flex-1 bg-border" />
                  </div>
                  {rows.map((b) => (
                    <div
                      key={JSON.stringify([b.role, b.market, b.basis, b.level])}
                      className="grid items-center gap-x-4 gap-y-1 pay-row"
                    >
                      <div>
                        <div className="text-sm font-medium">
                          {roleName(b.role)} {asI18n(b.level)}
                        </div>
                        <p className="text-xs text-muted-foreground">
                          {m.stats__marketPay({
                            market: marketName(b.market),
                            basis:
                              b.basis === 'total' ? m.stats__totalPay() : m[`stats__${b.basis}`](),
                          })}
                        </p>
                      </div>
                      <div
                        aria-hidden
                        className="relative col-span-2 row-start-2 h-2 rounded-full bg-muted md:col-span-1 md:row-auto"
                      >
                        <div
                          className="absolute inset-y-0 rounded-full bg-chart-1 stats-range"
                          data-start={(b.low / max) * 100}
                          data-share={((b.high - b.low) / max) * 100}
                        />
                      </div>
                      <div className="text-end">
                        <div className="text-sm font-semibold">
                          {m.stats__band({ currency, low: compact(b.low), high: compact(b.high) })}
                        </div>
                        <p className="text-xs text-muted-foreground">
                          {b.count === 1 ? m.stats__oneJob() : m.stats__jobs({ count: b.count })}
                        </p>
                      </div>
                    </div>
                  ))}
                </div>
              )
            })}
            <p className="text-xs leading-relaxed text-muted-foreground">{m.stats__salaryNote()}</p>
          </div>
        )}
      </CardContent>
    </Card>
  )
}

function Workplace({ mix, total }: Pick<Summary, 'mix' | 'total'>) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>{m.stats__workplace()}</CardTitle>
      </CardHeader>
      <CardContent>
        <div className="flex h-7 gap-1 overflow-hidden rounded-lg" aria-hidden>
          {mix
            .filter((item) => item.count)
            .map(({ key, count }) => (
              <div key={key} className={cn('stats-segment', tones[key])} data-share={count} />
            ))}
        </div>
        <ul className="mt-4 divide-y text-sm">
          {mix.map(({ key, count }) => (
            <li key={key} className="flex items-center gap-2 py-3">
              <span className={cn('size-2.5 shrink-0 rounded-sm', tones[key])} />
              <span className="me-auto">{m[`stats__${key}`]()}</span>
              <span className="font-semibold">{count}</span>
              <span className="w-12 text-end text-muted-foreground">{percent(count, total)}</span>
            </li>
          ))}
        </ul>
      </CardContent>
    </Card>
  )
}

function Activity({ weeks }: Pick<Summary, 'weeks'>) {
  const peak = Math.max(...weeks.map((w) => w.count))
  const count = weeks.reduce((sum, w) => sum + w.count, 0)
  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <span className="flex items-center gap-2">
            <CalendarDays className="size-4" />
            {m.stats__weekly()}
          </span>
        </CardTitle>
      </CardHeader>
      <CardContent>
        {peak ? (
          <div className="grid grid-cols-6 gap-1 text-center text-xs">
            {weeks.map((w) => (
              <div key={w.start} className="space-y-2">
                <div className="flex h-24 flex-col items-center justify-end gap-1 border-b">
                  <span className="font-semibold">{w.count}</span>
                  <div
                    className="w-3/5 max-w-12 rounded-t-md bg-chart-5 stats-height"
                    data-share={(w.count / peak) * 75}
                  />
                </div>
                <div className="text-muted-foreground">{weekLabel(w.start)}</div>
              </div>
            ))}
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">{m.stats__noWeeks()}</p>
        )}
        <p className="mt-4 text-xs text-muted-foreground">
          {m.stats__perWeek({ count })} · {m.stats__dates()}
        </p>
      </CardContent>
    </Card>
  )
}

function Locations({ markets, total }: Pick<Summary, 'markets' | 'total'>) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <span className="flex items-center gap-2">
            <MapPin className="size-4" />
            {m.stats__geo()}
          </span>
        </CardTitle>
      </CardHeader>
      <CardContent>
        <ul className="max-h-60 space-y-4 overflow-auto text-sm">
          {markets.map(([place, count]) => (
            <li key={place} className="flex items-center gap-3">
              <span className="w-1/3 break-words">{marketName(place)}</span>
              <div className="h-2 flex-1 rounded-full bg-muted">
                <div
                  className="h-full rounded-full bg-chart-1 stats-range"
                  data-share={(count / total) * 100}
                />
              </div>
              <span className="w-6 text-end font-semibold">{count}</span>
              <span className="w-10 text-end text-muted-foreground">{percent(count, total)}</span>
            </li>
          ))}
        </ul>
      </CardContent>
    </Card>
  )
}

export function RoleStats({ jobs }: { jobs: Job[] }) {
  const roles = useOnboarding().data?.search?.targets
  const listings = useMemo(() => jobs.map((job) => classify(job, roles ?? [])), [jobs, roles])
  const [chosen, chooseRole] = useViewText('stats:role', 'all')
  // A role type can be renamed or dropped while it is chosen.
  const role = listings.some((j) => j.role === chosen) ? chosen : 'all'
  const [place, chooseMarket] = useViewText('stats:market', 'all')
  const choices = [...new Set(listings.map((j) => j.market))].sort()
  const market = choices.find((each) => each === place) ?? 'all'
  const scope = listings.filter((j) => market === 'all' || j.market === market)
  const stats = summarize(scope.filter((j) => role === 'all' || j.role === role))
  const { total, companies, applied, replies, paid } = stats
  const remote = stats.mix.find((w) => w.key === 'remote')!.count
  return (
    <div className="space-y-4 pt-2 tabular-nums">
      <div className="flex flex-wrap items-center gap-2">
        <div role="group" aria-label={m.stats__role()} className="me-auto flex flex-wrap gap-1.5">
          {['all', ...(roles ?? []).map(({ name }) => name), otherRole].map((key) => {
            if (key !== 'all' && !listings.some((j) => j.role === key)) return null
            const count = key === 'all' ? scope.length : scope.filter((j) => j.role === key).length
            return (
              <Button
                key={key}
                size="sm"
                variant={role === key ? 'default' : 'outline'}
                aria-pressed={role === key}
                onClick={() => chooseRole(key)}
              >
                {key === 'all' ? m.stats__allRoles() : roleName(key)}
                <span className="opacity-80">{count}</span>
              </Button>
            )
          })}
        </div>
        <NativeSelect
          size="sm"
          aria-label={m.stats__location()}
          value={market}
          onChange={(event) => chooseMarket(event.currentTarget.value)}
        >
          <NativeSelectOption value="all">{m.stats__allMarkets()}</NativeSelectOption>
          {choices.map((place) => (
            <NativeSelectOption key={place} value={place}>
              {marketName(place)}
            </NativeSelectOption>
          ))}
        </NativeSelect>
      </div>
      {!total ? (
        <Card>
          <CardContent>
            <div className="flex flex-wrap items-center justify-between gap-3 text-sm">
              {jobs.length ? m.stats__noJobs() : m.stats__empty()}
              {jobs.length > 0 && (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    chooseRole('all')
                    chooseMarket('all')
                  }}
                >
                  {m.stats__reset()}
                </Button>
              )}
            </div>
          </CardContent>
        </Card>
      ) : (
        <>
          <Card>
            <CardContent>
              <div
                className="grid grid-cols-2 gap-y-6 gap-x-3 lg:grid-cols-4 lg:divide-x lg:*:not-first:ps-6"
                aria-live="polite"
              >
                <Metric
                  icon={BriefcaseBusiness}
                  tone="bg-score-good"
                  label={m.stats__total()}
                  value={total}
                  caption={
                    companies === 1
                      ? m.stats__oneCompany()
                      : m.stats__companies({ count: companies })
                  }
                />
                <Metric
                  icon={Monitor}
                  tone="bg-score-high"
                  label={m.stats__remote()}
                  value={percent(remote, total)}
                  caption={m.stats__remoteCount({ count: remote, total })}
                />
                <Metric
                  icon={Wallet}
                  tone="bg-score-fair"
                  label={m.stats__pay()}
                  value={percent(paid, total)}
                  caption={m.stats__payCount({ count: paid, total })}
                />
                <Metric
                  icon={MessagesSquare}
                  tone="bg-score-low"
                  label={m.stats__reply()}
                  value={percent(replies, applied)}
                  caption={
                    applied
                      ? m.stats__replies({ count: replies, total: applied })
                      : m.stats__noApps()
                  }
                />
              </div>
            </CardContent>
          </Card>
          <div className="grid min-w-0 gap-4 stats-panels">
            <PayBands bands={stats.bands} />
            <Workplace mix={stats.mix} total={total} />
            <Activity weeks={stats.weeks} />
            <Locations markets={stats.markets} total={total} />
          </div>
          <p className="text-xs text-muted-foreground">
            {m.stats__grouping()} {m.stats__responseNote()}
          </p>
        </>
      )}
    </div>
  )
}
