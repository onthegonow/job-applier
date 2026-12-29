// Reads LinkedIn's result cards, listing pages and place names as text. Nothing here opens a page.
import { countryOf, hasTerm, isCountry, matchesRole } from '../job-applier/job-search.js'
import type { JobSearch } from '../job-applier/onboarding.schemas.js'

export type Workplace = JobSearch['workplaces'][number]
export type Card = {
  title: string
  company: string
  place: string
  workplace: Workplace | null
}
const workplaces: Record<string, Workplace> = {
  'on-site': 'onsite',
  hybrid: 'hybrid',
  remote: 'remote',
}
export const workplaceNamed = (text: string): Workplace | null =>
  workplaces[text.trim().toLowerCase()] ?? null
export const workplaceNames: Record<Workplace, string> = {
  onsite: 'On-site',
  hybrid: 'Hybrid',
  remote: 'Remote',
}

const tidy = (text: string) => text.replace(/\s+/g, ' ').trim()
/** The same words, whatever their case, accents and spaces. */
export const plain = (text: string) =>
  tidy(text).normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()

/**
 * A result card, or null for any other control. Its parts are set apart by blank lines: the title,
 * the employer and the place come first. A card that is drawn in full has its title twice.
 */
export function cardOf(value: string): Card | null {
  const blocks = value
    .split(/\n[^\S\n]*\n/)
    .map((block) => block.trim())
    .filter(Boolean)
  if (blocks.length < 3) return null
  const [first, company, where] = blocks
  const title = tidy(first.split('\n').at(-1)!)
    .replace(/^Selected, /, '')
    .replace(/ \(Verified job\)$/, '')
  const [, place, named] = /^(.*?)(?: \(([^()]*)\))?$/.exec(tidy(where))!
  const workplace = workplaceNamed(named ?? '')
  return {
    title,
    company: tidy(company),
    place: workplace ? place : tidy(where),
    workplace,
  }
}

/** The controls in a page's text: `[12] button "…"`, a link with its address without the query. */
export const controlsIn = (text: string) =>
  [...text.matchAll(/^\[(\d+)\] (\S+) ("(?:[^"\\]|\\.)*")(.*)$/gm)].map(
    ([, ref, role, name, notes]) => ({
      ref: Number(ref),
      role,
      name: JSON.parse(name) as string,
      notes,
    }),
  )
export type PageControl = ReturnType<typeof controlsIn>[number]

/** The place that a result page really searched, such as "Berlin" for "Location Berlin (25 mi)". */
export function searchedPlace(text: string) {
  const control = controlsIn(text).find(
    ({ role, name }) => role === 'button' && /^Location \S/.test(name),
  )
  if (!control) return null
  const name = control.name.replace(/^Location /, '').replace(/ \(\d+ (?:mi|km)\)$/, '')
  return { ref: control.ref, name }
}

const parts = (place: string) =>
  plain(place)
    .split(/\s*,\s*/)
    .filter(Boolean)
/** Whether the page searched this place. It shows only the first part of the full name. */
export const honoured = (shown: string, name: string) => parts(shown)[0] === parts(name)[0]

/**
 * The suggestion that is the wanted place, or null. A town of the same name in another country comes
 * first at times. So a town's name alone means the city that its region is named after, and only
 * then LinkedIn's first. A name with a region or country must fit exactly one.
 */
export function placeAmong(wanted: string, names: string[]): string | null {
  const [town, ...rest] = parts(wanted)
  const country = countryOf(wanted)
  const fits = [...new Set(names.map(tidy))].filter((name) => {
    const [first, ...others] = parts(name)
    if (first !== town) return false
    if (country && countryOf(name) !== country) return false
    return rest.every(
      (part) => others.includes(part) || (country !== null && countryOf(part) === country),
    )
  })
  if (fits.length === 1 || rest.length) return fits.length === 1 ? fits[0] : null
  const major = fits.find((name) =>
    parts(name)
      .slice(1, -1)
      .some((region) => region === town || region.startsWith(`${town} `)),
  )
  return major ?? fits[0] ?? null
}

type Wanted = Pick<JobSearch, 'roles' | 'exclude' | 'workplaces'>

/** Why a job is left out, in words for the person, or null to keep it. */
export const titleReason = (title: string, { roles, exclude }: Wanted) =>
  hasTerm(title, exclude)
    ? 'The title is one to leave out.'
    : matchesRole(title, roles)
      ? null
      : 'The title fits none of the roles.'

/**
 * LinkedIn lists what is near the place, so only another country rules a job out. A job for a
 * whole country counts when it is remote and the person takes remote work.
 */
export function placeReason(
  { place, workplace }: Pick<Card, 'place' | 'workplace'>,
  searched: string,
  { workplaces: wanted }: Pick<Wanted, 'workplaces'>,
) {
  const country = countryOf(place)
  const home = countryOf(searched)
  if (country && home && country !== home) return `It is in ${place}, not near ${searched}.`
  const wide = isCountry(place) && !honoured(place, searched)
  if (wide && (workplace !== 'remote' || !takes(wanted, 'remote')))
    return `It names only ${place}, not ${searched}.`
  return null
}
const takes = (wanted: Workplace[], workplace: Workplace) =>
  !wanted.length || wanted.includes(workplace)
/** An unknown workplace rules nothing out. */
export const workplaceReason = (workplace: Workplace | null, { workplaces: wanted }: Wanted) =>
  workplace && !takes(wanted, workplace)
    ? `${workplaceNames[workplace]} is not a workplace you want.`
    : null

/**
 * What a listing's own page says. The browser's title has the job's title and the employer. The
 * place is on the first line that also says when it was posted.
 */
export function listingOf(page: { title: string; text: string }) {
  const named = page.title
    .replace(/^\(\d+\+?\) /, '')
    .split(' | ')
    .map(tidy)
  if (named.length < 3 || named.at(-1) !== 'LinkedIn') return null
  const [head] = page.text.split(/^# About the job$/m)
  const line = head.split('\n').find((each) => / · .*\bago\b/.test(each))
  const link = controlsIn(head)
    .filter(({ role }) => role === 'link' || role === 'button')
    .find(({ name }) => workplaceNamed(name))
  if (!line) return null
  return {
    title: named.slice(0, -2).join(' | '),
    company: named.at(-2)!,
    place: tidy(line.split(' · ')[0]),
    age: tidy(line.split(' · ')[1]),
    workplace: workplaceNamed(link?.name ?? ''),
  }
}

/** One job, however its title and employer are written. */
export const sameJob = (job: { title: string; company: string }) =>
  JSON.stringify([plain(job.title), plain(job.company)])

/** A page that asks for a pause or a proof instead of showing jobs. */
export const refusesUs = (page: { title: string; text: string }) =>
  /unusual activity|security (?:check|verification)|not a robot|too many requests|reached the .{0,40}limit|HTTP ERROR 429/i.test(
    page.title + '\n' + page.text.slice(0, 3000),
  )
