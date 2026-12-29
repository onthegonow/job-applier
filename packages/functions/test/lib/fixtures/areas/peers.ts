// Analyze LI Profile: five people who hold a role, as the assistant's answers give them. The people,
// employers and texts are all invented.
import type { Kysely } from 'kysely'
import type { DB } from '#job-db/schema.gen.js'
import {
  openStudy,
  picksMark,
  saveFound,
  saveOwnProfile,
  saveRead,
  saveSuggestions,
  setLearnState,
  setStudyState,
  voteProfile,
} from '../../../../src/job-applier/peer-study.js'
import type {
  LinkedInSection,
  PeerFound,
  PeerOption,
  PeerRead,
} from '../../../../src/job-applier/peer-study.schemas.js'

export const peerRole = { role: 'Ward Lead', industries: ['Health care', 'Logistics'] }
export const peerLink = (name: string) => `https://www.linkedin.com/in/${name}/`

const found = (name: string, company: string, industry: string): PeerFound => ({
  url: peerLink('synthetic-' + name.toLowerCase()),
  name: name + ' Sample',
  headline: 'Ward Lead at ' + company,
  company,
  companySize: '10,001+',
  industry,
  location: 'Exampleville',
})
export const peersFound = [
  found('Alba', 'Zorblatt Clinic', 'Health care'),
  found('Bram', 'Quibble Freight', 'Logistics'),
  found('Cleo', 'Zorblatt Clinic', 'Health care'),
  found('Dov', 'Mumblecrest Care', 'Health care'),
  found('Esme', 'Quibble Freight', 'Logistics'),
]
export const peerRead = (person: PeerFound): PeerRead => ({
  ...person,
  about: `Leads an invented ward at ${person.company}.`,
  experience: [
    {
      title: 'Ward Lead',
      company: person.company,
      dates: '2020 - Present',
      location: 'Exampleville',
      description: 'Plans made-up shifts for twelve wards.',
    },
  ],
  skills: ['Triage', 'Rostering'],
  education: ['Exampleville College, Nursing'],
  unreadable: [],
  extras: { featured: true, recommendations: 4 },
})
export const ownFound = found('Me', 'Placeholder Works', 'Logistics')

// One whole session, as a real one went: thirteen people found and read, seven of them with an
// About, five voted up (one with a note), two left out, six undecided, and what learning then
// suggested. The counts, votes and kinds of suggestion follow that session. Everyone is invented.
const session = [
  ['Alba', 'Zorblatt Clinic', 'Health care', 1, 'Clear headline with title and employer.'],
  ['Bram', 'Quibble Freight', 'Logistics', 0],
  ['Cleo', 'Zorblatt Clinic', 'Health care', 0],
  ['Dov', 'Mumblecrest Care', 'Health care', 1],
  ['Esme', 'Quibble Freight', 'Logistics', 0],
  ['Finn', 'Wobblestone Labs', 'Software', 1],
  ['Gwen', 'Wobblestone Labs', 'Software', -1],
  ['Hale', 'Fizzlewick Systems', 'Software', 1],
  ['Ines', 'Fizzlewick Systems', 'Software', 0],
  ['Jude', 'Mumblecrest Care', 'Health care', 0],
  ['Kofi', 'Snorkelby Media', 'Media', 1],
  ['Lena', 'Dribblefield Pay', 'Payments', -1],
  ['Milo', 'Dribblefield Pay', 'Payments', 0],
] as const
export const sessionPeers = session.map(([name, company, industry], i) => ({
  ...peerRead(found(name, company, industry)),
  about: i % 2 ? '' : `Leads an invented ward at ${company}.`,
}))
export const sessionVotes = session.flatMap(([name, , , vote, note]) =>
  vote ? [{ url: peerLink('synthetic-' + name.toLowerCase()), vote, note }] : [],
)
const differs = (what: string) =>
  `${what}: your profile says one thing and your résumé another. Which is right?`
const keep = { kind: 'keep', text: '' } as const
const idea = (n: number, section: LinkedInSection, support: number, text: string) => ({
  ...{ id: `synthetic-idea-${n}`, target: 'linkedin' as const, section, support, text },
  source: support ? ('research' as const) : ('resume' as const),
  ...{ current: null, options: [] as PeerOption[], recommended: null as number | null },
})
export const sessionIdeas = [
  ...['Years of practice', 'Placeholder Works revenue', 'Two job titles', 'A product count'].map(
    (what, n) => ({
      ...idea(n, 'profile', 0, differs(what)),
      options: [
        { kind: 'linkedin' as const, text: 'Invented version one' },
        { kind: 'resume' as const, text: 'Invented version two' },
      ],
    }),
  ),
  {
    ...idea(4, 'headline', 5, 'Put a divider between employer and field.'),
    current: 'Ward Lead at Placeholder Works',
    options: [
      { kind: 'wording' as const, text: 'Ward Lead | Logistics' },
      { kind: 'wording' as const, text: 'Ward Lead at Placeholder Works | Logistics' },
      keep,
    ],
    recommended: 1,
  },
  {
    ...idea(5, 'experience', 4, 'Name the wards you ran in each role.'),
    options: [{ kind: 'action' as const, text: 'Add the wards to each role.' }, keep],
    recommended: 0,
  },
  {
    ...idea(6, 'profile', 4, 'Most examples have a recommendation, and you have none.'),
    options: [keep],
  },
  { ...idea(7, 'skills', 3, 'List management skills by name.'), options: [keep] },
  { ...idea(8, 'about', 2, 'Say which role you hold now.'), options: [keep] },
]

export async function seedPeers(db: Kysely<DB>) {
  const studyId = await openStudy(db, { ...peerRole, origin: 'page' })
  await saveFound(db, studyId, sessionPeers)
  await saveRead(db, studyId, sessionPeers)
  await saveOwnProfile(db, studyId, peerRead(ownFound))
  for (const vote of sessionVotes) await voteProfile(db, { studyId, ...vote })
  await setStudyState(db, studyId, 'ready')
  await saveSuggestions(db, studyId, [...sessionIdeas], {
    refusedRules: 0,
    mark: await picksMark(db, studyId),
  })
  await setLearnState(db, studyId, 'done')
  return studyId
}
/** What the same session taught about how a résumé should read. */
export const stylePreference = 'Lead bullets with the scale of the product or team.'

/** What the assistant says about the first `count` examples: it uses all but every fourth. */
export const peerComments = (count: number) => ({
  comments: Array.from({ length: count }, (_, i) => ({
    number: i + 1,
    pick: i % 4 === 3 ? 'leave_out' : 'use',
    comment: i % 4 === 3 ? 'Its headline says little.' : 'Its headline names the role.',
  })),
})
