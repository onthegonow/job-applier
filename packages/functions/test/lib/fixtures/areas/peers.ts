// Role examples: five people who hold a role, as the assistant's answers give them. The people,
// employers and texts are all invented.
import type { PeerFound, PeerRead } from '../../../../src/job-applier/peer-study.schemas.js'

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
