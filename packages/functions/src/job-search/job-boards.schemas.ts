import { z } from 'zod'

const JobBoardEntry = z.object({
  id: z.string(),
  name: z.string(),
  url: z.string().describe('Empty when the site has no public address.'),
  type: z.enum([
    'Job board',
    'Job list',
    'List of job boards',
    'Newsletter',
    'Community',
    'Directory',
    'Employer',
    'Recruiter',
    'Career service',
  ]),
  focus: z.enum([
    'Arts and culture',
    'Climate and environment',
    'Communications',
    'Design and creative',
    'Diversity and inclusion',
    'Education',
    'Effective altruism',
    'General',
    'Government',
    'International development',
    'Journalism and media',
    'Nonprofits',
    'Philanthropy',
    'Progressive politics',
    'Science',
    'Social finance',
    'Social impact',
    'Startups',
    'Tech for good',
    'UK politics and policy',
    'US politics and policy',
    'Unions and organizing',
  ]),
  description: z.string(),
  notes: z.string(),
})
export type JobBoard = z.infer<typeof JobBoardEntry>

export const JobBoardDirectory = z.object({ boards: z.array(JobBoardEntry) })
