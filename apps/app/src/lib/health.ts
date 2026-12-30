import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { I18nString } from '@pikku/react'
import { m } from '@/i18n/messages'
import { desktop } from './desktop'
import {
  healthKinds,
  type HealthKind,
} from '../../../../packages/functions/src/health-outreach/prospects.schemas'

export const readProspects = () => desktop.post('/health-outreach/read', {})
export type Prospects = Awaited<ReturnType<typeof readProspects>>
export type Prospect = Prospects['prospects'][number]
type Change = Parameters<typeof desktop.post<'/health-outreach/change'>>[1]
export type Glp1 = Prospect['glp1']['status']
export type State = Prospect['state']

export const prospectsKey = ['health-prospects']
/** The main chat can add clinics at any time, so the list comes round. */
export const useProspects = () =>
  useQuery({ queryKey: prospectsKey, queryFn: readProspects, refetchInterval: 30_000 })

export const changeProspect = (change: Change) => desktop.post('/health-outreach/change', change)
export const withProspect = ({ prospects }: Prospects, next: Prospect): Prospects => ({
  prospects: prospects.map((each) => (each.domain === next.domain ? next : each)),
})

/** Saves a decision about one clinic at once. Texts are saved by `useAutosave`. */
export function useDecide(domain: string) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (change: Omit<Change, 'domain'>) => changeProspect({ domain, ...change }),
    onMutate: () => client.cancelQueries({ queryKey: prospectsKey }),
    onSuccess: (next) =>
      client.setQueryData<Prospects>(prospectsKey, (view) => view && withProspect(view, next)),
    onError: () => client.invalidateQueries({ queryKey: prospectsKey }),
  })
}

export function useDeleteProspect(domain: string, onGone: () => void) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: () => desktop.post('/health-outreach/delete', { domain }),
    onMutate: () => client.cancelQueries({ queryKey: prospectsKey }),
    onSuccess: () => {
      onGone()
      client.setQueryData<Prospects>(
        prospectsKey,
        (view) => view && { prospects: view.prospects.filter((each) => each.domain !== domain) },
      )
    },
  })
}

export const kinds = Object.keys(healthKinds) as HealthKind[]
export const kindLabels: Record<HealthKind, () => I18nString> = {
  preventive: m.health__kind_preventive,
  medspa: m.health__kind_medspa,
  functional: m.health__kind_functional,
  dermatology: m.health__kind_dermatology,
  weightloss: m.health__kind_weightloss,
}
export const stateLabels: Record<State, () => I18nString> = {
  found: m.health__state_found,
  kept: m.health__state_kept,
  skipped: m.health__state_skipped,
  contacted: m.health__state_contacted,
  talking: m.health__state_talking,
  closed: m.health__state_closed,
}
/** In the order of the list: whoever prescribes it comes first. */
export const glp1Order = ['yes', 'likely', 'none', 'unknown'] as const
export type Glp1Choice = (typeof glp1Order)[number]
export const glp1Of = ({ glp1 }: Prospect): Glp1Choice => glp1.status ?? 'unknown'
export const glp1Labels: Record<Glp1Choice, () => I18nString> = {
  yes: m.health__glp1_yes,
  likely: m.health__glp1_likely,
  none: m.health__glp1_none,
  unknown: m.health__glp1_unknown,
}

export type HealthFilter = { kind?: HealthKind; glp1?: Glp1Choice; state?: State }
/** The filter that a link names. Anything that is not a choice is dropped. */
export function healthFilter(search: Record<string, unknown>): HealthFilter {
  const pick = <T extends string>(choices: readonly T[], value: unknown) =>
    choices.find((choice) => choice === value)
  const kind = pick(kinds, search.kind)
  const glp1 = pick(glp1Order, search.glp1)
  const state = pick(Object.keys(stateLabels) as State[], search.state)
  return { ...(kind && { kind }), ...(glp1 && { glp1 }), ...(state && { state }) }
}
