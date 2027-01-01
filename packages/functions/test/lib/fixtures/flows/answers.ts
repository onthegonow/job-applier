// What the stand-in assistant answers, by the name a scenario calls the task. The texts themselves
// are in `../fixtures/areas/`.
import type { Fixture, Task } from './assistant.js'
import {
  alikeRequirements,
  bakersCompared,
  bakerLetter,
  bakerRequirements,
  bakerFocus,
  bakerReviewed,
  bakerTailored,
  bakerLetterReviewed,
} from '../areas/documents.js'
import { listingOf, listings, scores, starRaises, starRead, unstated } from '../areas/discovery.js'
import { onlyPosted, whoHiresTask } from '../areas/job-search.js'
import { fillAsWorker, matchedQuestions, plannerForm, taskData } from '../areas/forms.js'
import { readingScores, reading, replyAnswers } from '../areas/interviews.js'
import { mailbox, newMail, readMailbox } from '../areas/mail.js'
import { clinicMessage, clinicsListed, contactFound, websiteOf } from '../areas/health.js'
import {
  account,
  drafted,
  found,
  linkedInNow,
  patterned,
  placed,
  send,
  sorted,
} from '../areas/outreach.js'
import { requestMailbox } from './seeds.js'
import {
  ownFound,
  peerComments,
  peerRead,
  sessionIdeas,
  sessionPeers,
  stylePreference,
} from '../areas/peers.js'

const numbers = (count: number) => Array.from({ length: count }, (_, i) => i + 1)
const letter = () => ({ focus: bakerFocus, text: bakerLetter })
// The reviewer is told that it is one. Each document has a prompt of its own.
const reviewer = 'You are the sole independent adversarial reviewer'
const resumeTask = 'Tailor the supplied résumé'
const letterTask = 'Write a plain-text cover letter'

/** The new mail of this run. The late message is in the mailbox only for the task that names it. */
const { late, ...sent } = newMail(Date.now())
/** What the stand-in notices on the form, beside a remark that repeats an answer. */
export const noticedOnTheForm = 'The form also offers a made up bread test.'
export const mail = { late, sent }
/** What a reader makes up. Nobody said it, so the app leaves it out. */
const invented = { ...reading.items[0], quotes: [{ segmentId: 0, text: 'Nobody said this.' }] }
/** The times and the draft that the assistant proposes for the interview request. */
export const replyProposal = replyAnswers.proposal(requestMailbox)
const calendar = { kind: 'connector.calendar.read' } as const

export type AssistantNote = (text: string) => void
type Answer = Omit<Fixture, 'name' | 'answer'> & {
  /** `note` keeps what the assistant did or saw. The step `answersTasks` returns it as `notes`. */
  answer: object | ((task: Task, note: AssistantNote) => object | Promise<object>)
}
const readsMail = (inbox: (typeof late)[]): Answer => ({
  kind: 'connector.gmail.read',
  when: /Decide which job application each email is about/,
  answer: ({ prompt }, note) => {
    const answer = readMailbox(prompt, inbox)
    answer.read.forEach(note)
    return answer
  },
})
/** One job as the app gives it to be scored. */
export type AskedJob = {
  jobId: string
  title: string
  company: string
  location: string
  posting: string | null
}

/**
 * What any scenario can be asked about in between, whenever a posting was saved. It is answered
 * without counting, so no scenario depends on when it comes.
 */
export const inBetween = {
  inBetween: true,
  kind: 'text',
  when: whoHiresTask,
  answer: ({ prompt }) => {
    const { jobs } = JSON.parse(prompt.slice(prompt.lastIndexOf('\n'))) as AskedJobs
    return {
      jobs: jobs.map(({ jobId, posting }) =>
        posting?.includes(onlyPosted)
          ? { jobId, hires: 'client', described: 'a mapping lab', quote: onlyPosted }
          : { jobId, hires: 'company' },
      ),
    }
  },
} satisfies Answer

type AskedJobs = { jobs: AskedJob[]; tracks?: { trackId: string }[]; learned?: { id: string }[] }
/** Every job that is about a product goes to the first track. */
const trackFor = (title: string, [{ trackId }]: { trackId: string }[]) => ({
  id: /product/i.test(title) ? trackId : null,
  reason: 'Synthetic reason for the track.',
})

export const answers: Record<string, Answer> = {
  'list the mailboxes': {
    kind: 'connector.gmail.read',
    when: /Find out which mailboxes you can read here/,
    answer: { mailboxes: [{ address: mailbox }, { address: requestMailbox }] },
  },
  'read new mail': readsMail(Object.values(sent)),
  'read late mail': readsMail([...Object.values(sent), late]),
  'read the transcript': {
    kind: 'text',
    when: /You read the transcript of one job interview/,
    answer: { items: [...reading.items, invented] },
  },
  'score the interview': {
    kind: 'text',
    when: /You are an interview coach/,
    answer: readingScores,
  },
  'propose a reply': { ...calendar, answer: replyProposal },
  'send the reply': { kind: 'connector.gmail.send', answer: replyAnswers.sent },
  'look in the sent mail': {
    kind: 'connector.gmail.read',
    answer: replyAnswers.inSentMail(requestMailbox, true),
  },
  'read the form': {
    kind: 'browser.read',
    when: /^Capture only\./m,
    answer: ({ prompt }) => {
      const { company, title } = taskData(prompt)
      return { ...plannerForm, company, title }
    },
  },
  'compare the questions': {
    kind: 'text',
    when: /Match the open fields of a job application form/,
    answer: ({ prompt }) => matchedQuestions(prompt),
  },
  'fill the form': {
    kind: 'browser.act',
    when: /Call approved_form_answers once/,
    answer: async ({ prompt, step }, note) => {
      const entered: Record<string, unknown> = {}
      const answer = await fillAsWorker(prompt, step, entered)
      note(JSON.stringify(entered))
      const [told] = Object.values(entered)
        .map(String)
        .sort((a, b) => b.length - a.length)
      const remarks = [noticedOnTheForm, `It shows ${told}`].map((text) => ({
        ...{ kind: 'unexpected', text },
      }))
      return { ...answer, remarks }
    },
  },
  'find people to write to': {
    kind: 'browser.read',
    when: /Find 2–5 relevant current employees/,
    answer: { account, leads: [found] },
  },
  'sort the messages': {
    kind: 'text',
    when: /Sort first messages that a job seeker sent/,
    answer: sorted,
  },
  'read where they work': {
    kind: 'text',
    when: /Read where each of the contacts under Data works/,
    answer: placed,
  },
  'write the notes': {
    kind: 'text',
    when: /Write the first LinkedIn message from a job seeker/,
    answer: drafted,
  },
  'suggest rules for messages': {
    kind: 'text',
    when: /^You study the first LinkedIn messages/m,
    answer: patterned,
  },
  'look at LinkedIn': {
    kind: 'browser.read',
    when: /Find out what the member has already sent/,
    answer: linkedInNow,
  },
  'send a message': {
    kind: 'browser.act',
    when: /Only process supplied recipients/,
    answer: async ({ prompt, step }, note) => {
      const sends: string[] = []
      await send(prompt, ({ name, input }) => step(name, input as Record<string, unknown>), sends)
      sends.forEach(note)
      return {}
    },
  },
  'find clinics': {
    kind: 'browser.read',
    when: /^Find clinics and practices/m,
    answer: { clinics: clinicsListed },
  },
  'read a clinic’s website': {
    kind: 'browser.read',
    when: /^Read the supplied clinic’s own website/m,
    answer: ({ prompt }) => {
      const { name, website } = JSON.parse(prompt.split('Data: ').at(-1)!)
      return websiteOf(name, website)
    },
  },
  'find a clinic’s contact': {
    kind: 'browser.read',
    when: /^Find the LinkedIn page of the supplied clinic/m,
    answer: contactFound,
  },
  'write to a clinic': {
    kind: 'text',
    when: /^Write a short first message from the person to a clinic/m,
    answer: { message: clinicMessage },
  },
  'score jobs': {
    kind: 'text',
    when: /Judge how well each job below fits this person/,
    answer: ({ prompt }, note) => {
      const asked = prompt.slice(prompt.lastIndexOf('\n{') + 1)
      note(asked)
      const { jobs, tracks } = JSON.parse(asked) as AskedJobs
      return {
        jobs: jobs.map(({ jobId, company, title }) => ({
          jobId,
          ...(tracks && { track: trackFor(title, tracks) }),
          staying: {
            ...unstated,
            facts: [
              { kind: 'team', quote: 'You decide what is built next & why.', from: 'posting' },
              { kind: 'funding', quote: 'Nobody ever wrote this.', from: 'posting' },
            ],
          },
          // A posting of the tracker itself is none of the listings.
          ...(listingOf(company, title)?.scores ?? scores(50, 50)),
        })),
      }
    },
  },
  'read the star': {
    kind: 'text',
    when: /They just chose `job` themselves/,
    // A job that another scenario starred or applied to can wait to be read too. It teaches nothing.
    answer: ({ prompt }) => {
      const { job } = JSON.parse(prompt.slice(prompt.lastIndexOf('\n{') + 1)) as { job: AskedJob }
      return job.title === listings[5].posting.title ? starRead : { ...starRead, sentences: [] }
    },
  },
  // Every job fits the sentence, and its place is then as good as that.
  'apply the sentence': {
    kind: 'text',
    when: /Each job below was scored for one person/,
    answer: ({ prompt }) => {
      const { jobs, learned } = JSON.parse(prompt.slice(prompt.lastIndexOf('\n{') + 1)) as AskedJobs
      const sentences = (learned ?? []).map(({ id }) => ({
        ...{ id, covers: true, score: starRaises, reason: 'The work is at home.' },
      }))
      return { jobs: jobs.map(({ jobId }) => ({ jobId, sentences })) }
    },
  },
  'check that it works': { kind: 'text', when: /19 plus 23/, answer: { sum: 42 } },
  'find people who hold the role': {
    kind: 'browser.read',
    when: /Return only JSON \{"people":/,
    answer: { people: sessionPeers },
  },
  'read profiles': {
    kind: 'browser.read',
    when: /Return only JSON \{"profiles":/,
    // Only the people this task names, as a real worker would.
    answer: ({ prompt }) => ({ profiles: sessionPeers.filter(({ url }) => prompt.includes(url)) }),
  },
  'read own profile': {
    kind: 'browser.read',
    when: /Return only JSON \{"profile":/,
    answer: { profile: peerRead(ownFound) },
  },
  'comment on the examples': {
    kind: 'text',
    when: /Return only JSON \{"comments":/,
    answer: peerComments(sessionPeers.length),
  },
  'compare with the picks': {
    kind: 'text',
    when: /Return only JSON \{"linkedin":/,
    answer: {
      // The ideas that rest on examples. The others compare the profile with a résumé.
      linkedin: sessionIdeas
        .filter(({ support }) => support > 0)
        .map(({ id: _id, target: _target, support, ...idea }) => ({
          ...idea,
          examples: numbers(support),
        })),
      resume: [{ kind: 'style', section: 'bullet', text: stylePreference, examples: numbers(3) }],
    },
  },
  'read the requirements': {
    kind: 'text',
    when: /^Extract every hiring qualification/m,
    answer: bakerRequirements,
  },
  'read the similar requirements': {
    kind: 'text',
    when: /^Extract every hiring qualification/m,
    answer: alikeRequirements,
  },
  'compare the requirements': {
    kind: 'text',
    when: /^Compare the requirements of a new job posting/m,
    answer: ({ prompt }) => bakersCompared(prompt),
  },
  'check the résumé': {
    kind: 'text',
    when: /^Review the entire supplied document/m,
    answer: {
      findings: bakerRequirements.requirements.map((_, i) => ({
        ...{ number: i + 1, status: 'missing', reason: 'Not shown.', quotes: [] },
      })),
    },
  },
  'write the résumé': {
    kind: 'text',
    when: new RegExp(`${resumeTask}(?![^]*${reviewer})`),
    answer: ({ prompt }) => bakerTailored(prompt),
  },
  'review the résumé': {
    kind: 'text',
    when: new RegExp(`${resumeTask}[^]*${reviewer}`),
    answer: ({ prompt }) => bakerReviewed(prompt),
  },
  'write the letter': {
    kind: 'text',
    when: new RegExp(`${letterTask}(?![^]*${reviewer})`),
    answer: letter,
  },
  'review the letter': {
    kind: 'text',
    when: new RegExp(`${letterTask}[^]*${reviewer}`),
    answer: (task) => bakerLetterReviewed(task.prompt),
  },
}
