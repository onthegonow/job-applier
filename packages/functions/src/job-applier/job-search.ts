import type { JobSearch, JobSearchView } from './onboarding.schemas.js'
import type { ScoringProfile } from './scout.js'

const linkedInSearch = 'https://www.linkedin.com/jobs/search/'
// LinkedIn's own numbers for its workplace filter.
const workplaceCodes = { onsite: '1', remote: '2', hybrid: '3' }

/** The LinkedIn searches for what the person looks for, one for each keyword and place. */
export function linkedInSearches({
  roles,
  locations,
  workplaces,
  exclude,
  queries,
}: JobSearch): JobSearchView['linkedin'] {
  const places = locations.length ? locations : [null]
  // Quoted, LinkedIn looks for the words of a title together.
  const quoted = (title: string) => `"${title.replaceAll('"', '')}"`
  const without = exclude.map((title) => ' NOT ' + quoted(title)).join('')
  const words = queries.length ? queries : roles.map((role) => quoted(role) + without)
  return words.flatMap((keywords) => {
    if (keywords.startsWith('https://www.linkedin.com/jobs/'))
      return [{ keywords, location: null, url: keywords }]
    return places.map((location) => {
      const query = new URLSearchParams({ keywords })
      if (location) query.set('location', location)
      if (workplaces.length)
        query.set('f_WT', workplaces.map((each) => workplaceCodes[each]).join(','))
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

const everyWord = (
  text: string,
  term: string,
  same: (found: string, wanted: string) => boolean,
) => {
  const found = titleWords(text)
  const wanted = titleWords(term)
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
  'Alabama AL,Alaska AK,Arizona AZ,Arkansas AR,California CA,Colorado CO,Connecticut CT,Delaware DE,Florida FL,Georgia GA,Hawaii HI,Idaho ID,Illinois IL,Indiana IN,Iowa IA,Kansas KS,Kentucky KY,Louisiana LA,Maine ME,Maryland MD,Massachusetts MA,Michigan MI,Minnesota MN,Mississippi MS,Missouri MO,Montana MT,Nebraska NE,Nevada NV,New Hampshire NH,New Jersey NJ,New Mexico NM,New York NY,North Carolina NC,North Dakota ND,Ohio OH,Oklahoma OK,Oregon OR,Pennsylvania PA,Rhode Island RI,South Carolina SC,South Dakota SD,Tennessee TN,Texas TX,Utah UT,Vermont VT,Virginia VA,Washington WA,West Virginia WV,Wisconsin WI,Wyoming WY'
const stateCodes = new Map(
  states.split(',').map((state) => [state.slice(0, -3).toLowerCase(), state.slice(-2)]),
)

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
