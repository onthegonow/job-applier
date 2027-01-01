// Discovery and scoring: postings as the browser captures them, what the assistant writes about each
// after reading it, and how it scores them by what matters to the person.
import type { CapturedPosting, PostingReview } from '../../../../src/job-applier/scout.schemas.js'
import type { Staying } from '../../../../src/scoring/staying.schemas.js'
import type { Factor, FactorScores } from '../../../../src/job-applier/search-priorities.schemas.js'

/** Most important first. It gives the weights 33, 27, 20, 13 and 7. */
export const order: Factor[][] = [
  ['role'],
  ['salary'],
  ['experienceFit'],
  ['location'],
  ['industry'],
]
export const scores = (
  role: number | null,
  salary: number | null,
  rest: number | null = 50,
): FactorScores => {
  const of = (score: number | null) => ({ score, reason: 'Synthetic reason.' })
  return {
    location: of(rest),
    role: of(role),
    experienceFit: of(rest),
    salary: of(salary),
    industry: of(rest),
    stayingPower: { score: null, reason: 'Nothing is stated.' },
  }
}

/** An answer that read no fact about how long the job is likely to last. */
export const unstated: Staying = { facts: [], role: null, business: null }

type Listing = {
  posting: CapturedPosting
  review: PostingReview
  scores: FactorScores
  /** By `order`: the known scores by their weights, without the weight of the unknown ones. */
  total: number | null
}
const listing = (
  { url, company, title, place }: { url: string; company: string; title: string; place: string },
  review: Partial<PostingReview>,
  answer: FactorScores,
  total: number | null,
): Listing => {
  const work = `${company} looks for a ${title}. You decide what is built next & why. `
  const paragraph = work + 'You talk to the people who use it every week. '.repeat(8)
  const pay = review.pay ? `The pay is ${review.pay}.` : 'Tell us what you expect to earn.'
  return {
    posting: {
      ...{ url, title, header: `${company}\n${title}\n${place} · 2 days ago\nEasy Apply\nSave` },
      html: `<h2>About the job</h2><p class="x">${paragraph.replaceAll('&', '&amp;')}</p><ul><li>${pay}</li></ul>`,
      body: `About the job\n\n${paragraph}\n\n${pay}`,
    },
    review: {
      ...{
        location: place,
        market: 'Other',
        mode: 'Hybrid',
        age: '2 days ago',
        tags: ['Software'],
      },
      ...{ fit: 4, reason: 'Led a product of the same kind.', check: 'Is the team size stated?' },
      ...review,
    },
    scores: answer,
    total,
  }
}
const linkedIn = (id: number) => `https://www.linkedin.com/jobs/view/${id}/`
/** One more than one question to the assistant holds. */
export const listings = [
  listing(
    {
      ...{ url: linkedIn(9100000001), company: 'Marrowby Maps', title: 'Head of Product' },
      place: 'Berlin, Germany',
    },
    { pay: '€120,000 – €140,000 a year', fit: 5 },
    scores(100, 90, 80),
    // (33 × 100 + 27 × 90 + 40 × 80) / 100
    89.3,
  ),
  listing(
    {
      ...{ url: linkedIn(9100000002), company: 'Pottersfield', title: 'Product Lead, Kilns' },
      place: 'Hamburg, Germany',
    },
    {},
    // The posting does not say what it pays: (33 × 80 + 40 × 60) / 73
    scores(80, null, 60),
    69,
  ),
  listing(
    {
      ...{ url: linkedIn(9100000003), company: 'Zorblatt Tools', title: 'Director of Product' },
      place: 'Berlin, Germany',
    },
    { pay: '€95,000 a year', fit: 3 },
    scores(60, 40, 50),
    50.6,
  ),
  listing(
    {
      url: 'https://careers.greenloom.example/open/head-of-product?ref=77',
      ...{ company: 'Greenloom', title: 'Head of Product (m/w/d) – Garn & Stoffe' },
      place: 'Leipzig, Germany',
    },
    { pay: '€110,000 a year' },
    scores(90, 70, 70),
    76.6,
  ),
  listing(
    {
      ...{ url: linkedIn(9100000005), company: 'Oxbow Ferries', title: 'Product Lead' },
      place: 'Remote, Portugal',
    },
    { mode: 'Remote', fit: 2 },
    scores(null, null, null),
    null,
  ),
  listing(
    {
      ...{ url: linkedIn(9100000006), company: 'Quillfeather', title: 'Junior Product Analyst' },
      place: 'Berlin, Germany',
    },
    { pay: '€45,000 a year', fit: 1 },
    scores(0, 0, 20),
    8,
  ),
]
/** How the assistant reads a star on a job that is far away, and the score its sentence gives. */
export const starRead = {
  ...{ despite: ['location' as const], because: ['a day a week at home'], same: [] },
  sentences: [
    {
      ...{ factor: 'location' as const, against: [] },
      text: 'When a day a week at home is stated, a far place is acceptable.',
    },
  ],
}
export const starRaises = 80
/** Finds a listing by its title and company, as the app gives them to the assistant. */
export const listingOf = (company: string, title: string) =>
  listings.find(
    ({ posting }) => posting.title === title && posting.header.startsWith(company + '\n'),
  )
