// Invented people who set up Job Applier. No name, company or résumé here is real.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { z } from 'zod'
import type { SaveJobSearchInput } from '../../../../src/job-applier/onboarding.schemas.js'
import type {
  ResumeDocument,
  ResumePreferencesInput,
} from '../../../../src/job-applier/resume-reading.schemas.js'
import type { SearchIdeas } from '../../../../src/job-applier/search-ideas.schemas.js'
import type {
  SaveSearchPrioritiesInput,
  Weights,
} from '../../../../src/job-applier/search-priorities.schemas.js'

type Search = z.infer<typeof SaveJobSearchInput>

/** What the person says to each question. A question that is left out ends the run. */
export type Answers = {
  mainThread: { say: string }
  /** Only asked when the app sees more than one assistant. */
  assistant: { say: string }
  /** Whether the app may look for it. */
  lookForResume: { say: string }
  resume: { say: string }
  /** `change` is what the assistant makes of it. Without it, the ideas are taken as they are. */
  ideas: { say: string; change?: Partial<Search & { industries: string[] }> }
  /** Only asked when neither the ideas nor the person named a place. */
  where: { say: string; change: Partial<Search> }
  search: { say: string }
  /** Without `input` the person skips the ranking, and only that is saved. */
  priorities: { say: string; input?: z.infer<typeof SaveSearchPrioritiesInput> }
  browser: { say: string }
  summary: { say: string }
  paper: { say: string; input: z.infer<typeof ResumePreferencesInput> }
  moreResumes: { say: string }
  finish: { say: string }
  firstSearch: { say: string }
  reading: { say: string }
}

export type Persona = {
  name: string
  about: string
  /** The résumés in their home folder. */
  files: { path: string; text: string; daysOld: number }[]
  /** The path of the one they mean. */
  resume: string
  /** What a model would make of that résumé. */
  reading: ResumeDocument
  ideas: SearchIdeas
  answers: Partial<Answers>
  expected: {
    search: Required<Omit<Search, 'queries' | 'savedAt'>> & { industries: string[] }
    /** Null when they skipped the ranking. */
    weights: Weights | null
    paper: 'letter' | 'a4' | 'both'
  }
}

const read = (name: string) => readFileSync(join(import.meta.dirname, name), 'utf8')

/** Said by everyone who has nothing special to say. */
const usual = {
  mainThread: { say: 'Yes, use this chat.' },
  assistant: { say: 'I opened Settings and chose this one.' },
  lookForResume: { say: 'Yes, please look for it.' },
  resume: { say: 'Yes, that is the latest one.' },
  search: { say: 'Yes, that is right.' },
  browser: { say: 'No, use my own browser.' },
  summary: { say: 'Yes, all of it is right.' },
  paper: { say: 'Letter is fine.', input: { paper: 'letter' } },
  moreResumes: { say: 'One is enough.' },
  finish: { say: 'Yes, finish the setup.' },
  firstSearch: { say: 'Not now, thank you.' },
  reading: { say: 'Yes, that is my résumé.' },
} satisfies Partial<Answers>

const idea = (text: string, reason: string) => ({ text, reason })
/** A kind of role with its titles from the lowest level up. The person has reached `level`. */
const role = (text: string, reason: string, level: number, ...titles: string[]) => ({
  ...idea(text, reason),
  level,
  titles: titles.map((title, i) => ({ title, level: i + 1 })),
})
const entry = { title: '', organization: '', place: '', dates: '', text: [], bullets: [] }
const section = { text: [], bullets: [], entries: [] }

export const personas: Persona[] = [
  {
    name: 'chief-of-staff',
    about: 'A chief of staff in Pennsylvania whose résumé is not the newest file on the Mac.',
    files: [
      { path: 'Documents/Work/Fernwick-Resume.md', text: read('chief-of-staff.md'), daysOld: 40 },
      {
        path: 'Downloads/Resume of an applicant.md',
        text: '# Somebody Else\nWarehouse lead',
        daysOld: 1,
      },
    ],
    resume: 'Documents/Work/Fernwick-Resume.md',
    reading: {
      name: 'Odalys Fernwick',
      headline: 'Chief of Staff',
      contacts: [{ kind: 'other', text: 'Pittsburgh, Pennsylvania' }],
      summary: ['Runs the office of a hospital president and keeps its yearly plan on course.'],
      sections: [
        {
          ...section,
          heading: 'Experience',
          entries: [
            {
              ...entry,
              title: 'Chief of Staff',
              organization: 'Zorblatt Hospital Group',
              place: 'Pittsburgh, Pennsylvania',
              dates: '2020 to today',
              bullets: [
                'Runs the weekly leadership meeting and follows up on every decision.',
                'Built the yearly plan for nine clinics with their finance leads.',
              ],
            },
            {
              ...entry,
              title: 'Operations Manager',
              organization: 'Quorvane Freight',
              dates: '2015 to 2020',
              bullets: ['Led a team of twelve across two warehouses.'],
            },
          ],
        },
        { ...section, heading: 'Skills', text: ['Budgeting, board papers, hybrid teams'] },
      ],
    },
    ideas: {
      roles: [
        role(
          'Chief of Staff',
          'This is the title held since 2020.',
          2,
          'Deputy Chief of Staff',
          'Chief of Staff',
          'Senior Chief of Staff',
        ),
        role(
          'Operations',
          'Led operations before that.',
          1,
          'Operations Manager',
          'Director of Operations',
          'Chief Operating Officer',
        ),
      ],
      industries: [idea('Health care', 'Works for a hospital group.')],
      locations: [idea('Pennsylvania', 'The résumé names Pittsburgh.')],
      workplaces: [{ text: 'hybrid', reason: 'The skills name hybrid teams.' }],
      keywords: [idea('Hospitals', 'Works for a hospital group.')],
      exclude: [idea('Executive Assistant', 'Shares the office, but is another job.')],
    },
    answers: {
      ...usual,
      resume: { say: 'No, that one is an applicant’s. Mine is Fernwick-Resume, in Work.' },
      ideas: { say: 'Keep all of them.' },
      priorities: {
        say: 'Role first, then location and salary together, then fit, then industry.',
        input: {
          ranking: [['role'], ['location', 'salary'], ['experienceFit'], ['industry']],
          preferences: { salary: 'At least 140,000 USD a year' },
        },
      },
    },
    expected: {
      search: {
        roles: [
          'Senior Chief of Staff',
          'Chief of Staff',
          'Deputy Chief of Staff',
          'Chief Operating Officer',
          'Director of Operations',
          'Operations Manager',
        ],
        industries: ['Health care'],
        locations: ['Pennsylvania'],
        workplaces: ['hybrid'],
        keywords: ['Hospitals'],
        exclude: ['Executive Assistant'],
      },
      weights: {
        role: 34,
        location: 23,
        salary: 23,
        experienceFit: 13,
        industry: 7,
        stayingPower: 0,
      },
      paper: 'letter',
    },
  },
  {
    name: 'nurse',
    about: 'A nurse who leaves the ward for teaching, so the suggested search is wrong for her.',
    files: [{ path: 'Desktop/Tamsin Orrery CV.txt', text: read('nurse.md'), daysOld: 3 }],
    resume: 'Desktop/Tamsin Orrery CV.txt',
    reading: {
      name: 'Tamsin Orrery',
      headline: 'Registered Nurse',
      contacts: [{ kind: 'other', text: 'Columbus, Ohio' }],
      summary: ['Eleven years on hospital wards, and three of them teaching new colleagues.'],
      sections: [
        {
          ...section,
          heading: 'Experience',
          entries: [
            {
              ...entry,
              title: 'Registered Nurse',
              organization: 'Vellichor Ward Services',
              place: 'Columbus, Ohio',
              dates: '2014 to today',
              bullets: [
                'Cares for up to six patients in each shift.',
                'Wrote the training week that every new nurse on the ward now takes.',
              ],
            },
          ],
        },
        {
          ...section,
          heading: 'Education',
          entries: [
            {
              ...entry,
              title: 'Nursing diploma',
              organization: 'Umberfield College',
              dates: '2011 to 2014',
            },
          ],
        },
        { ...section, heading: 'Licences', text: ['Registered nurse, state of Ohio'] },
      ],
    },
    ideas: {
      roles: [
        role(
          'Nursing',
          'Eleven years on a ward.',
          1,
          'Registered Nurse',
          'Charge Nurse',
          'Nurse Manager',
        ),
      ],
      industries: [idea('Hospitals', 'Eleven years in one.')],
      locations: [idea('Ohio', 'The résumé names Columbus.')],
      workplaces: [{ text: 'onsite', reason: 'Works on a ward.' }],
      keywords: [idea('Patient care', 'Cares for patients in each shift.')],
      exclude: [idea('Nurse Recruiter', 'Shares a word, but is another job.')],
    },
    answers: {
      ...usual,
      ideas: {
        say: 'No more ward work. I want to train clinical staff, from home or partly in Ohio. Leave out nurse jobs.',
        change: {
          roles: ['Clinical Educator', 'Healthcare Trainer'],
          industries: ['Medical devices', 'Hospitals'],
          workplaces: ['remote', 'hybrid'],
          keywords: ['Staff training'],
          exclude: ['Registered Nurse', 'Charge Nurse'],
        },
      },
      priorities: {
        say: 'Location, role, fit, salary. The industry does not matter.',
        input: {
          ranking: [['location'], ['role'], ['experienceFit'], ['salary']],
          doesNotMatter: ['industry'],
        },
      },
    },
    expected: {
      search: {
        roles: ['Clinical Educator', 'Healthcare Trainer'],
        industries: ['Medical devices', 'Hospitals'],
        locations: ['Ohio'],
        workplaces: ['remote', 'hybrid'],
        keywords: ['Staff training'],
        exclude: ['Registered Nurse', 'Charge Nurse'],
      },
      weights: {
        location: 40,
        role: 30,
        experienceFit: 20,
        salary: 10,
        industry: 0,
        stayingPower: 0,
      },
      paper: 'letter',
    },
  },
  {
    name: 'graduate',
    about:
      'A new graduate with a thin plain-text résumé that names no place, who skips the ranking.',
    files: [{ path: 'Documents/resume.txt', text: read('graduate.md'), daysOld: 2 }],
    resume: 'Documents/resume.txt',
    reading: {
      name: 'Bram Quillfeather',
      headline: '',
      contacts: [],
      summary: [],
      sections: [
        {
          ...section,
          heading: 'Education',
          entries: [
            {
              ...entry,
              title: 'Bachelor of Geography',
              organization: 'Umberfield College',
              dates: '2022 to 2026',
            },
          ],
        },
        {
          ...section,
          heading: 'Work',
          entries: [
            {
              ...entry,
              title: 'Library assistant',
              organization: 'Umberfield College',
              dates: 'Summer 2025',
              bullets: ['Put maps in order.'],
            },
          ],
        },
      ],
    },
    ideas: {
      roles: [
        role(
          'GIS analysis',
          'A degree in geography and work with maps.',
          1,
          'Junior GIS Analyst',
          'GIS Analyst',
          'Senior GIS Analyst',
        ),
      ],
      industries: [],
      locations: [],
      workplaces: [],
      keywords: [],
      exclude: [],
    },
    answers: {
      ...usual,
      ideas: { say: 'That sounds good.' },
      where: {
        say: 'Dublin or Cork. Any kind of workplace.',
        change: { locations: ['Dublin', 'Cork'] },
      },
      priorities: { say: 'Skip that, please.' },
      paper: { say: 'A4, please.', input: { paper: 'a4' } },
    },
    expected: {
      search: {
        roles: ['Senior GIS Analyst', 'GIS Analyst', 'Junior GIS Analyst'],
        industries: [],
        locations: ['Dublin', 'Cork'],
        workplaces: [],
        keywords: [],
        exclude: [],
      },
      weights: null,
      paper: 'a4',
    },
  },
]

/** Who sets the app up in the scenarios. Two résumés are on this Mac, and the newest is not theirs. */
export const newPerson = personas.find(({ name }) => name === 'chief-of-staff')!
