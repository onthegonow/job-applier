// The Health track: clinics as an assistant's research brings them. The clinics, people and texts are
// all invented.
import type { FoundProspect } from '../../../../src/health-outreach/prospects.schemas.js'

const unknown = {
  linkedin: null,
  glp1: { status: null, evidence: null, url: null },
  homeopathy: { status: 'unchecked', url: null },
  city: 'Exampleville',
  sites: null,
  sign: null,
  people: [],
  businessEmail: null,
  address: null,
  jobs: [],
  why: null,
  concerns: null,
} satisfies Partial<FoundProspect>

/** Nearly everything is known of it. */
export const fullClinic = {
  name: 'Synthetic Longevity Clinic',
  website: 'https://www.longevity.example/en/',
  linkedin: null,
  kind: 'Preventive health',
  glp1: {
    status: 'yes',
    evidence: 'Its price list names a supervised GLP-1 program.',
    url: 'https://longevity.example/prices',
  },
  homeopathy: { status: 'clear', url: 'https://longevity.example/treatments' },
  city: 'Exampleville',
  sites: 3,
  sign: {
    text: 'Opened a third site',
    url: 'https://longevity.example/news',
    date: '2026-11-02',
  },
  people: [
    {
      name: 'Noor Invented',
      role: 'Founder',
      linkedin: 'https://www.linkedin.com/in/synthetic-noor/',
      source: 'https://longevity.example/team',
    },
    { name: 'Robin Sample', role: 'Operations', linkedin: null, source: 'Team page' },
  ],
  businessEmail: 'hello@longevity.example',
  address: '1 Made-up Street, Exampleville',
  jobs: [
    {
      title: 'Practice manager',
      url: 'https://longevity.example/jobs/1',
      posted: '2026-12-01',
    },
  ],
  why: 'It grows and has nobody for its patient app.',
  concerns: 'The founder decides everything.',
} satisfies FoundProspect

/** Its name is that of an employer in the tracker, where LinkedIn outreach has people. */
export const trackedClinic = {
  ...unknown,
  name: 'Zorblatt Tools, Inc.',
  website: 'zorblatt-clinic.example',
  kind: 'med spa',
  glp1: { status: 'no evidence', evidence: null, url: null },
  homeopathy: { status: 'hold', url: 'https://zorblatt-clinic.example/services' },
} satisfies FoundProspect

export const likelyClinic = {
  ...unknown,
  name: 'Placeholder Skin Studio',
  website: 'https://skin.example',
  kind: 'Dermatology',
  glp1: { status: 'likely', evidence: 'It offers weight visits.', url: 'https://skin.example' },
} satisfies FoundProspect

export const clinics = [likelyClinic, trackedClinic, fullClinic]
