// LinkedIn as the search for jobs meets it: the box that knows places, result pages and listings.
// Every name and text is invented.
import type { StandInPage } from '../stand-in-chrome.js'

type Listing = {
  id: number
  title: string
  company: string
  /** As a card says it. */
  place: string
  workplace?: string
  /** As its own page says it. */
  full: string
}
const listing = (
  id: number,
  title: string,
  company: string,
  place: string,
  workplace?: string,
  full = 'Berlin, Berlin, Germany',
): Listing => ({ id, title, company, place, workplace, full })

export const found = {
  /** Fits. */
  first: listing(9000000081, 'Head of Product', 'Marrowby Tools', 'Berlin', 'Hybrid'),
  /** Remote in the whole country. */
  second: listing(9000000082, 'Head of Product Design', 'Quillfen', 'Germany', 'Remote', 'Germany'),
  /** The card does not say where the work is done. Its page does. */
  onsite: listing(9000000083, 'Head of Product, Maps', 'Tarnside', 'Berlin'),
  title: listing(9000000084, 'Product Specialist', 'Marrowby Tools', 'Berlin', 'Hybrid'),
  excluded: listing(9000000085, 'Head of Product Intern', 'Quillfen', 'Berlin', 'Hybrid'),
  abroad: listing(9000000086, 'Head of Product', 'Oakmere', 'United States', 'Remote'),
  dutch: listing(
    ...([9000000087, 'Head of Product', 'Zilverdam', 'Amsterdam', 'Hybrid'] as const),
    'Amsterdam, North Holland, Netherlands',
  ),
}
export const searchPlaces = {
  berlin: 'Berlin, Germany',
  amsterdam: 'Amsterdam, Netherlands',
  /** Two places fit this. */
  unclear: 'Springfield, United States',
}

const card = ({ title, company, place, workplace }: Listing, drawn = true) => {
  const where = workplace ? `${place} (${workplace})` : place
  const parts = [
    drawn ? `${title} (Verified job)\n${title} ` : title,
    company,
    where,
    'Posted 2 weeks ago\n2 weeks ago',
  ]
  return { name: parts.join(' ').replace(/\s+/g, ' '), value: parts.join('\n\n') }
}
/** LinkedIn's results: first a page that is soon replaced, then the one that works. */
const results = (shown: string, geoId: string, listings: Listing[]): StandInPage => ({
  rebuilds: true,
  controls: [
    { name: `Location ${shown} (25 mi)`, later: ' (closed)', to: '/jobs/search/?box=1' },
    ...listings.map((each, i) => ({
      ...card(each, i % 2 === 0),
      dies: i === 0,
      to: `/jobs/search/?geoId=${geoId}&currentJobId=${each.id}`,
    })),
    { name: 'Next' },
  ],
})
/** How the question starts that asks who hires, which comes whenever a posting was saved. */
export const whoHiresTask = /decide who the person hired will work for/
/** What one posting says: its company does not hire for itself. */
export const onlyPosted = 'We are working with a leading mapping lab to fill this role.'
const pageOf = ({ id, title, company, full, workplace }: Listing): StandInPage => {
  const work = `${company} looks for a ${title}. `.repeat(12).trim()
  const text = id === found.second.id ? `${work} ${onlyPosted}` : work
  return {
    title: `(2) ${title} | ${company} | LinkedIn`,
    text: `${title}\n${full} · 2 weeks ago · 40 people clicked apply\n[90] link "${workplace ?? 'On-site'}"\n# About the job\n${text}`,
    controls: [{ name: 'Save the job' }],
    section: { html: `<p>${text}</p>`, body: text },
  }
}
/** What an employer wrote about a job, in enough words to know it again. */
export const postingOf = ({ title, company }: Pick<Listing, 'title' | 'company'>) =>
  Array.from({ length: 30 }, (_, i) => `As ${title} at ${company} you lead team ${i}.`).join(' ')
/** A job's own page on a later day. */
export const laterPage = (
  job: Pick<Listing, 'title' | 'company' | 'full'>,
  state: 'open' | 'closed' | 'silent',
  text = postingOf(job),
): StandInPage => {
  const { title, company, full } = job
  const closed = state === 'closed' ? '\nNo longer accepting applications' : ''
  const apply = state === 'open' ? `\n[7] button "Easy Apply to ${title}"` : ''
  return {
    title: `${title} | ${company} | LinkedIn`,
    text: `${title}\n${full} · Reposted 3 weeks ago · Over 100 people${closed}${apply}\n# About the job\nWe are no longer accepting applications by mail. ${text}`,
  }
}
/** An employer's own page for a job, with another job under it. Nobody can apply there any more. */
export const closedForm = (title: string): StandInPage => ({
  title: `${title} – Careers`,
  text: `Careers\n# ${title}\nBerlin\nThis opportunity is closed and is no longer accepting applications.\n# The job\nYou lead a team.\n# Other jobs\nProduct Specialist`,
  controls: [{ name: 'Closed', notes: ' (disabled)' }],
})
/** What can come in place of a posting. */
export const deadPages = {
  broken: { title: 'LinkedIn', text: '[3] link "Home"\nSomething went wrong\nTry again' },
  feed: { title: '(3) Feed | LinkedIn', text: 'A post of somebody else' },
  unreachable: { fails: true },
  empty: { title: '', text: '' },
} satisfies Record<string, StandInPage>
const chosen = (geoId: string) => `/jobs/search/?chosen=${geoId}&geoId=${geoId}`
/** A place in the box. Only those under “Recent” are links with LinkedIn's number. */
const suggestion = (name: string, geoId: string) => ({ name, role: 'option', to: chosen(geoId) })
const recent = (name: string, geoId: string) => ({
  ...{ name, role: 'link', under: 'Recent', href: `/jobs/search/?geoId=${geoId}` },
})
const typed = (text: string) => `/jobs/search/?typed=${encodeURIComponent(text)}`
const box = (notes: string) => [
  { name: 'Location Berlin (25 mi)', later: ' (open)' },
  { name: 'Location', role: 'textbox', notes, under: '# Location' },
]
const amsterdam = 'Amsterdam, North Holland, Netherlands'
const boxFor = (text: string, ...offered: StandInPage['controls'] & object) => ({
  [typed(text)]: { controls: [...box(' (filled)'), { name: 'All', under: 'Places' }, ...offered] },
})

/** The site's pages. `more` replaces some of them. */
export const linkedInPages = (more: Record<string, StandInPage> = {}) => ({
  // It opens with the place searched last.
  '/jobs/search/': results('Berlin', '101', []),
  '/jobs/search/?box=1': {
    controls: [
      ...box(' (filled)'),
      { name: 'Clear location', to: '/jobs/search/?box=2', dies: true },
      recent('Berlin, Berlin, Germany', '101'),
      recent('Springfield, Illinois, United States', '667'),
    ],
  },
  '/jobs/search/?box=2': {
    controls: [...box(' (blank)'), recent('Berlin, Berlin, Germany', '101')],
    typed: Object.fromEntries(Object.values(searchPlaces).map((text) => [text, typed(text)])),
  },
  ...boxFor(
    searchPlaces.amsterdam,
    suggestion('Amsterdam, New York, United States', '666'),
    suggestion(amsterdam, '102'),
  ),
  ...boxFor(
    searchPlaces.unclear,
    suggestion('Springfield, Illinois, United States', '667'),
    suggestion('Springfield, Missouri, United States', '668'),
  ),
  [chosen('102')]: {
    controls: [{ name: 'Location Amsterdam (25 mi)', later: ' (closed)' }],
  },
  '/jobs/search/?geoId=101': results('Berlin', '101', [
    ...[found.first, found.title, found.excluded, found.abroad, found.second, found.onsite],
  ]),
  '/jobs/search/?geoId=102': results('Amsterdam', '102', [found.dutch]),
  ...Object.fromEntries(
    Object.values(found).map((each) => [`/jobs/view/${each.id}/`, pageOf(each)]),
  ),
  ...more,
})
