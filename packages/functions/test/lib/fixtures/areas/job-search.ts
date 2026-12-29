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
const results = (shown: string, geoId: string, listings: Listing[]): StandInPage => ({
  controls: [
    { name: `Location ${shown} (25 mi)`, to: '/jobs/search/?box=1' },
    ...listings.map((each, i) => ({
      ...card(each, i % 2 === 0),
      to: `/jobs/search/?geoId=${geoId}&currentJobId=${each.id}`,
    })),
    { name: 'Next' },
  ],
})
const pageOf = ({ title, company, full, workplace }: Listing): StandInPage => {
  const text = `${company} looks for a ${title}. `.repeat(12).trim()
  return {
    title: `(2) ${title} | ${company} | LinkedIn`,
    text: `${title}\n${full} · 2 weeks ago · 40 people clicked apply\n[90] link "${workplace ?? 'On-site'}"\n# About the job\n${text}`,
    controls: [{ name: 'Save the job' }],
    section: { html: `<p>${text}</p>`, body: text },
  }
}
const suggestion = (name: string, geoId: string) => ({
  ...{ name, role: 'link', href: `/jobs/search/?geoId=${geoId}` },
  to: `/jobs/search/?geoId=${geoId}`,
})
const typed = (text: string) => `/jobs/search/?typed=${encodeURIComponent(text)}`

/** The site's pages. `more` replaces some of them. */
export const linkedInPages = (more: Record<string, StandInPage> = {}) => ({
  '/jobs/search/': results('Berlin', '101', []),
  '/jobs/search/?box=1': {
    controls: [
      { name: 'Location', role: 'textbox', notes: ' (filled)' },
      { name: 'Clear location', to: '/jobs/search/?box=2' },
    ],
  },
  '/jobs/search/?box=2': {
    controls: [{ name: 'Location', role: 'textbox', notes: ' (blank)' }],
    typed: Object.fromEntries(Object.values(searchPlaces).map((text) => [text, typed(text)])),
  },
  [typed(searchPlaces.berlin)]: {
    controls: [suggestion('Berlin, Berlin, Germany', '101')],
  },
  [typed(searchPlaces.amsterdam)]: {
    controls: [
      suggestion('Amsterdam, New York, United States', '666'),
      suggestion('Amsterdam, North Holland, Netherlands', '102'),
    ],
  },
  [typed(searchPlaces.unclear)]: {
    controls: [
      suggestion('Springfield, Illinois, United States', '667'),
      suggestion('Springfield, Missouri, United States', '668'),
    ],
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
