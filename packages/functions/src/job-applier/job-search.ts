import type { JobSearch, JobSearchView } from './onboarding.schemas.js'
import type { ScoringProfile } from './scout.js'

export const linkedInSearch = 'https://www.linkedin.com/jobs/search/'
// LinkedIn's own numbers for its workplace filter.
const workplaceCodes = { onsite: '1', remote: '2', hybrid: '3' }

/**
 * One search for a kind of role, however many of its titles the person picked. LinkedIn finds a
 * quoted title also inside a longer one, so "Nurse" already finds "Head Nurse".
 */
function wordsOf({ titles }: { titles: string[] }) {
  const phrase = (title: string) =>
    ` ${title
      .toLowerCase()
      .split(/[^\p{L}\p{N}+#]+/u)
      .filter(Boolean)
      .join(' ')} `
  const needed = titles.filter(
    (title, i) =>
      !titles.some(
        (other, j) =>
          i !== j &&
          phrase(title).includes(phrase(other)) &&
          (phrase(title) !== phrase(other) || j < i),
      ),
  )
  const any = needed.map(quoted).join(' OR ')
  return needed.length > 1 ? `(${any})` : any
}
// Quoted, LinkedIn looks for the words of a title together.
const quoted = (title: string) => `"${title.replaceAll('"', '')}"`

/** The words of each search: the person's own, or one for each kind of role. */
export function searchWords({
  targets,
  exclude,
  queries,
}: Pick<JobSearch, 'targets' | 'exclude' | 'queries'>) {
  const without = exclude.map((title) => ' NOT ' + quoted(title)).join('')
  return queries.length ? queries : targets.map((role) => wordsOf(role) + without)
}
/** How a place is remembered, however the person writes it. */
export const placeKey = (place: string) => place.trim().replace(/\s+/g, ' ').toLowerCase()

/**
 * The LinkedIn searches for what the person looks for, one for each kind of role and place. A place
 * leaves out the remote jobs that are listed elsewhere, so who wants remote work also gets a
 * remote search of each whole country, or of anywhere when a place does not tell its country.
 *
 * LinkedIn goes by a place's number and ignores its name: without `geoIds` for a place, its page
 * shows whichever place was searched last. It also keeps only one of several workplaces, so they
 * are named only when there is one.
 */
export function linkedInSearches(
  { targets, locations, workplaces, exclude, queries }: JobSearch,
  geoIds: ReadonlyMap<string, string> = new Map(),
): JobSearchView['linkedin'] {
  const local = (locations.length ? locations : [null]).map((location) => ({
    location,
    workplaces,
  }))
  const everywhere = workplaces.includes('remote')
    ? [...new Set(locations.map(countryOf))]
        .filter(
          (country) => !locations.some((each) => isCountry(each) && countryOf(each) === country),
        )
        .map((location) => ({ location, workplaces: ['remote' as const] }))
    : []
  return searchWords({ targets, exclude, queries }).flatMap((keywords) => {
    if (keywords.startsWith('https://www.linkedin.com/jobs/'))
      return [{ keywords, location: null, url: keywords }]
    return [...local, ...everywhere].map(({ location, workplaces }) => {
      const query = new URLSearchParams({ keywords })
      if (location) query.set('location', location)
      const geoId = location && geoIds.get(placeKey(location))
      if (geoId) query.set('geoId', geoId)
      if (workplaces.length === 1) query.set('f_WT', workplaceCodes[workplaces[0]])
      return { keywords, location, url: linkedInSearch + '?' + query }
    })
  })
}

const small = new Set(['of', 'the', 'and', 'for', 'de', 'du', 'des'])
export const titleWords = (text: string) =>
  text
    .toLowerCase()
    .split(/[^\p{L}\p{N}+#]+/u)
    .filter((word) => word && !small.has(word))

/** Short forms of a title, which count as the same words. */
const shortTitles = new Map([
  ['vp', ['vice', 'president']],
  ['svp', ['senior', 'vice', 'president']],
  ['cpo', ['chief', 'product', 'officer']],
])
const inFull = (text: string) => titleWords(text).flatMap((word) => shortTitles.get(word) ?? [word])

const everyWord = (
  text: string,
  term: string,
  same: (found: string, wanted: string) => boolean,
) => {
  const found = inFull(text)
  const wanted = inFull(term)
  return wanted.length > 0 && wanted.every((word) => found.some((each) => same(each, word)))
}

/** Whether a text has every word of one of these terms, exactly: "Intern" is not in "Internal". */
export const hasTerm = (text: string, terms: string[]) =>
  terms.some((term) => everyWord(text, term, (found, wanted) => found === wanted))

/** Whether a title has every word of a role type. "Electric" also finds "Electrician". */
export const matchesRole = (title: string, roles: string[], exclude: string[] = []) =>
  roles.some((role) => everyWord(title, role, (found, wanted) => found.startsWith(wanted))) &&
  !hasTerm(title, exclude)

const states =
  'Alabama AL,Alaska AK,Arizona AZ,Arkansas AR,California CA,Colorado CO,Connecticut CT,Delaware DE,District of Columbia DC,Florida FL,Georgia GA,Hawaii HI,Idaho ID,Illinois IL,Indiana IN,Iowa IA,Kansas KS,Kentucky KY,Louisiana LA,Maine ME,Maryland MD,Massachusetts MA,Michigan MI,Minnesota MN,Mississippi MS,Missouri MO,Montana MT,Nebraska NE,Nevada NV,New Hampshire NH,New Jersey NJ,New Mexico NM,New York NY,North Carolina NC,North Dakota ND,Ohio OH,Oklahoma OK,Oregon OR,Pennsylvania PA,Rhode Island RI,South Carolina SC,South Dakota SD,Tennessee TN,Texas TX,Utah UT,Vermont VT,Virginia VA,Washington WA,West Virginia WV,Wisconsin WI,Wyoming WY'
const stateCodes = new Map(
  states.split(',').map((state) => [state.slice(0, -3).toLowerCase(), state.slice(-2)]),
)

let countries: Map<string, string> | undefined
/** English names and two-letter codes of countries, by their lower-case spelling. */
function countryNames() {
  if (countries) return countries
  const names = new Intl.DisplayNames(['en'], { type: 'region', fallback: 'none' })
  const letters = [...'ABCDEFGHIJKLMNOPQRSTUVWXYZ']
  countries = new Map([['usa', 'United States']])
  for (const code of letters.flatMap((first) => letters.map((second) => first + second))) {
    const name = code === 'ZZ' ? undefined : names.of(code)
    if (name) countries.set(code.toLowerCase(), name).set(name.toLowerCase(), name)
  }
  return countries
}

/** The country of a place such as "Columbus, Ohio" or "Berlin, Germany", or null if unclear. */
export function countryOf(place: string): string | null {
  const last = plain(place.split(',').at(-1)!)
  return isState(last) ? 'United States' : (countryNames().get(last) ?? null)
}
const plain = (place: string) => place.replaceAll('.', '').trim().toLowerCase()
const isState = (place: string) =>
  stateCodes.has(place) || [...stateCodes.values()].includes(place.toUpperCase())
export const isCountry = (place: string) =>
  !isState(plain(place)) && countryNames().has(plain(place))

/** Whether a posting's location is in a place. LinkedIn writes "Philadelphia, PA". */
export function isIn(location: string, place: string) {
  const code = stateCodes.get(place.toLowerCase())
  return (
    location.toLowerCase().includes(place.toLowerCase()) ||
    (!!code && new RegExp(`, ${code}\\b`).test(location))
  )
}

const anywhere = 'Remote'
const elsewhere = 'Other'

/** How postings are ranked for a person who has not tuned their own weights. */
export function searchProfile({ locations, workplaces }: JobSearch): ScoringProfile {
  return {
    weights: { fit: 70, network: 10, priority: 0, location: 20 },
    networkCap: 1,
    priority: [],
    markets: {
      ...Object.fromEntries(locations.map((place) => [place, 1])),
      [anywhere]: !workplaces.length || workplaces.includes('remote') ? 1 : 0,
      // Without a place, anywhere is fine, unless the person wants only remote work.
      [elsewhere]: !locations.length && workplaces.join() !== 'remote' ? 1 : 0,
    },
  }
}
