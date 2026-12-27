// Plays both sides of setup: an invented person, and the assistant in their main thread. It has no
// order of its own. It does what the first open line of the app's guide says, through the calls the
// plugin makes, and stops at anything in the guide that it or the person has no words for.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { basename } from 'node:path'
import type { z } from 'zod'
import type { MainResumeReading } from '../../src/job-applier/resume-reading.schemas.js'
import type { ResumeTree } from '../../src/job-applier/resume-tree.schemas.js'
import type {
  Onboarding,
  ResumeCandidates,
  SaveJobSearchInput,
} from '../../src/job-applier/onboarding.schemas.js'
import type { SearchPriorities } from '../../src/job-applier/search-priorities.schemas.js'
import type {
  BindMainThreadOutput,
  ReadMainThreadOutput,
} from '../../src/functions/providers/main-thread.function.js'
import type {
  ClaimTaskOutput,
  ListTasksOutput,
  ReadTaskPartOutput,
  SubmitTaskOutput,
} from '../../src/functions/assistant/tasks.schemas.js'
import { assistantApps } from '../../src/providers/adapters/apps.js'
import { pluginHeader, pluginVersion } from '../../src/providers/adapters/plugin-files.js'
import type { Answers, Persona } from './fixtures/onboarding/personas.js'

type State = z.infer<typeof Onboarding>
type Search = z.infer<typeof SaveJobSearchInput>

/** The run and the app's guide no longer agree, or the app did something else than expected. */
export class Deviation extends Error {
  override name = 'Deviation'
}

export type Line = { who: 'Assistant' | 'Person' | 'Call' | 'Result' | 'Note'; text: string }
/** Calls the app as the plugin does. */
export type Post = (path: string, body: unknown) => Promise<{ status: number; body: unknown }>
export type Access = { url: string; token: string }

/** What the plugin sends with each call. */
export const asPlugin =
  ({ url, token }: Access, send: (request: Request) => Promise<Response> = fetch): Post =>
  async (path, body) => {
    const answer = await send(
      new Request(url + path, {
        method: 'POST',
        headers: {
          Origin: new URL(url).origin,
          'Content-Type': 'application/json',
          Authorization: 'Bearer ' + token,
          [pluginHeader]: pluginVersion,
        },
        body: JSON.stringify(body),
      }),
    )
    const text = await answer.text()
    try {
      return { status: answer.status, body: text ? JSON.parse(text) : null }
    } catch {
      return { status: answer.status, body: { message: 'This is not an answer of Job Applier.' } }
    }
  }

/** What a model would answer. Setup asks for two things, told apart by the answer they want. */
export function modelAnswer({ name, ideas, reading }: Persona, prompt: string) {
  // The first line of every invented résumé. It is JSON in the prompt.
  if (!prompt.includes(reading.name))
    throw new Deviation(`A task for a model does not hold the résumé of ${name}.`)
  if (prompt.includes('{"roles":[')) return ideas
  if (prompt.includes('{"name":"","headline":""')) return reading
  throw new Deviation('Setup asks a model for something that no scripted answer fits.')
}

type Topic = {
  name: string
  /** Finds its lines of the guide. The first topic that fits a line has it. */
  line: RegExp
  /** What it may ask the person. Any other question in its lines is a new one. */
  asks?: RegExp
  /** The app's tools that its lines may name. */
  tools?: string[]
  /** `wait` when the app is still working on it. A line with no `act` only informs. */
  act?: (state: State) => Promise<void | 'wait'>
}

const sentences = (line: string) => line.split(/(?<=[.?!][”"]?)\s+/)
const asksSomething = (sentence: string) =>
  /\b(?:ask|offer)\b|\?/i.test(sentence.replace(/\b(?:never|do not) ask\b/gi, ''))

type Options = {
  post: Post
  persona: Persona
  /** The assistant whose thread becomes the main one. */
  assistant: string
  /** The one the person picks, if the app asks. Left out, it is the same one. */
  picks?: string
  /** The person's home folder, when the app looks there. Without it they paste their résumé. */
  home?: string
  tell?: (line: Line) => void
  /** How long the app may take for one thing, and the pause between two looks. */
  patience?: { limitMs: number; everyMs: number }
}

export async function setUpPerson({
  post,
  persona,
  assistant,
  picks = assistant,
  home,
  tell = () => {},
  patience = { limitMs: 4000, everyMs: 5 },
}: Options) {
  const { expected } = persona
  const lines: Line[] = []
  const say = (who: Line['who'], text: string) => {
    const line = { who, text }
    lines.push(line)
    tell(line)
  }
  const brief = (value: unknown) => {
    const text = JSON.stringify(value) ?? 'nothing'
    return text.length > 300 ? text.slice(0, 300) + '…' : text
  }

  async function request<T>(path: string, body: unknown) {
    const { status, body: answer } = await post(path, body)
    if (status === 200) return answer as T
    const { message } = (answer ?? {}) as { message?: string }
    throw new Deviation(`${path} was refused with ${status}: ${message ?? 'no reason given'}`)
  }
  /** Looks again until the app is done with something. */
  async function until(what: string, done: () => Promise<boolean>) {
    for (const end = Date.now() + patience.limitMs; !(await done());) {
      if (Date.now() > end)
        throw new Deviation(`${what} took longer than ${patience.limitMs / 1000} seconds.`)
      await new Promise((resolve) => setTimeout(resolve, patience.everyMs))
    }
  }
  const called: string[] = []
  async function tool<T = State>(name: string, input: object = {}, shown?: (result: T) => unknown) {
    say('Call', `${name} ${brief(input)}`)
    called.push(name)
    const { result } = await request<{ result: T }>('/assistant/tools/call', { name, input })
    const seen = result as Partial<State> | null
    say('Result', brief(shown ? shown(result) : seen?.next ? { next: seen.next } : result))
    return result
  }
  /** The person's scripted answer. */
  function ask<K extends keyof Answers>(topic: K, question: string): Answers[K] {
    say('Assistant', question)
    const answer = persona.answers[topic]
    if (!answer)
      throw new Deviation(`${persona.name} has no scripted answer for “${topic}”: ${question}`)
    say('Person', answer.say)
    return answer as Answers[K]
  }

  // The main thread, before anything else.
  const caller = { assistant, thread: randomUUID() }
  const thread = await request<z.infer<typeof ReadMainThreadOutput>>('/assistant/thread/read', {
    caller,
  })
  if (thread.mainThread) throw new Deviation('This app already has a main thread.')
  if (!thread.next?.includes('bind_main_thread'))
    throw new Deviation(`The app does not ask for a main thread. It says: ${thread.next}`)
  ask('mainThread', 'Should this thread be your main job application manager?')
  const bind = async (more: object = {}) => {
    say('Call', `bind_main_thread ${brief(more)}`)
    const bound = await request<z.infer<typeof BindMainThreadOutput>>('/assistant/thread/bind', {
      caller,
      ...more,
    })
    say('Result', bound.next)
    return bound
  }
  const { schedule } = await bind()
  if (schedule) {
    say('Note', `The assistant schedules its check, every ${schedule.everyMinutes} minutes.`)
    await bind({ automation: 'simulated-check' })
    await request('/assistant/updates/poll', { thread: caller.thread })
  }

  const offered = await request<{ tools: { name: string }[] }>('/assistant/tools/list', {})
  const known = offered.tools.map(({ name }) => name)

  let search: Partial<Search> = {}
  const texts = <T extends string>(ideas: { text: T }[] = []) => ideas.map(({ text }) => text)

  const topics: Topic[] = [
    {
      name: 'assistant',
      line: /No assistant is chosen/,
      asks: /which one Job Applier should use/,
      tools: ['chooseAssistant'],
      act: async () => {
        const { name } = assistantApps.find(({ id }) => id === picks)!
        ask('assistant', 'Which assistant should Job Applier use? I suggest this one.')
        await tool('chooseAssistant', { assistant: name })
      },
    },
    {
      name: 'greeting',
      line: /^Greet the person|^Setup was started before/,
      act: async ({ assistant: name }) =>
        say(
          'Assistant',
          `Hello, I will manage your job search in Job Applier. It uses ${name}. First your résumé, then the jobs you want.`,
        ),
    },
    { name: 'manners', line: /^Ask one thing at a time/, asks: /one thing at a time/ },
    {
      name: 'priorities',
      line: /saveSearchPriorities/,
      asks: /rank what matters most/,
      tools: ['saveSearchPriorities', 'readSearchPriorities'],
      act: async () => {
        const { input = { skip: true as const } } = ask(
          'priorities',
          'What matters most in a job: location, role, experience fit, salary or industry? Ties, “doesn’t matter” and “skip” are fine.',
        )!
        const { weights } = await tool<z.infer<typeof SearchPriorities>>(
          'saveSearchPriorities',
          input,
          (saved) => saved.weights,
        )
        say(
          'Assistant',
          weights
            ? `Saved as ${brief(weights)}. You can change this at any time.`
            : 'Skipped. You can still rank them whenever you like.',
        )
      },
    },
    { name: 'scan', line: /probably a scan/, asks: /./, act: async () => stopFor('scan') },
    {
      name: 'reading failed',
      line: /could not be read/,
      tools: ['getResumeReading', 'readResumeAgain'],
      act: async () => {
        const { problem } = await tool<z.infer<typeof MainResumeReading>>('getResumeReading')
        throw new Deviation(`The résumé could not be read: ${problem}`)
      },
    },
    {
      name: 'not read yet',
      line: /has not been read/,
      tools: ['readResumeAgain'],
      act: async () => void (await tool('readResumeAgain')),
    },
    {
      name: 'being read',
      line: /is now reading the main résumé/,
      act: async () => 'wait',
    },
    {
      name: 'reading',
      line: /approveMainResume/,
      asks: /whether it is right/,
      tools: ['getResumeReading', 'approveMainResume', 'readResumeAgain'],
      act: async () => {
        const { state, revision, review } = await tool<z.infer<typeof MainResumeReading>>(
          'getResumeReading',
          {},
          ({ state, revision, review }) => ({
            state,
            revision,
            unmatched: review?.unmatched,
            leftOut: review?.leftOut,
          }),
        )
        same(
          'the reading',
          [state, review],
          ['review', { resume: persona.reading, unmatched: [], leftOut: [] }],
        )
        ask(
          'reading',
          `I read your résumé, ${review!.resume.name}. Nothing is missing. Is it right?`,
        )
        await tool('approveMainResume', { revision })
        // An assistant that reads on right away must not be told to ask again.
        const { resume, guide } = await read()
        same('the approved résumé', resume?.reading, 'ready')
        if (guide?.includes('approveMainResume'))
          throw new Deviation('The guide asks again for a résumé that is already approved.')
      },
    },
    {
      name: 'resume',
      line: /where their résumé is|findResumes|importResumes|no résumé, offer|^Call saveMainResume/,
      asks: /where their résumé is|latest version|text pasted here|draft one|which one is the main/,
      tools: ['findResumes', 'importResumes', 'saveMainResume'],
      act: chooseResume,
    },
    {
      name: 'ideas being read',
      line: /is reading the résumé for ideas/,
      asks: /describe the job/,
      act: async () => 'wait',
    },
    {
      name: 'ideas',
      line: /describe the job they want/,
      asks: /what to keep|describe the job/,
      tools: ['suggestJobSearch'],
      act: async ({ suggested: { ideas, problem } }) => {
        const change = ask(
          'ideas',
          ideas
            ? `Your résumé suggests ${texts(ideas.roles).join(', ')}, in ${texts(ideas.locations).join(', ') || 'no place it names'}. Nothing is searched for before your yes. What should I keep, change or drop?`
            : `${problem ?? 'The résumé gave no ideas.'} Please describe the job you want.`,
        )!.change
        // Without ideas from the app, the person names what they would have kept.
        const from = ideas ?? persona.ideas
        search = {
          roles: texts(from.roles),
          locations: texts(from.locations),
          workplaces: texts(from.workplaces),
          keywords: texts(from.keywords),
          exclude: texts(from.exclude),
          ...change,
        }
      },
    },
    {
      name: 'where',
      line: /remote, hybrid or on-site/,
      asks: /^Ask where/,
      act: async () => {
        if (search.locations?.length) return
        const place = ask('where', 'Where, and does remote, hybrid or on-site matter?')!
        search = { ...search, ...place.change }
      },
    },
    {
      name: 'before the end',
      line: /^Everything else is saved/,
      asks: /before any search is offered/,
    },
    {
      name: 'finish',
      line: /finishOnboarding/,
      tools: ['saveMainResume', 'saveJobSearch', 'saveResumePreferences', 'finishOnboarding'],
      act: async ({ resume }) => {
        same('the résumé at the end of setup', resume?.reading, 'ready')
        ask('finish', 'Is there anything to change, or shall I finish the setup?')
        const { guide } = await tool('finishOnboarding')
        // Both are open for a new person, and readActionItems lists the same two.
        for (const offer of [/start the first search now/, /connecting mail is optional/])
          if (!offer.test(guide ?? '')) throw new Deviation(`The end of setup lacks ${offer}.`)
        ask('firstSearch', 'Setup is complete. Shall I start the first search now?')
      },
    },
    {
      name: 'search',
      line: /saveJobSearch/,
      tools: ['saveJobSearch'],
      act: async () => {
        ask('search', `So: ${brief(search)}. Is that right?`)
        await tool('saveJobSearch', search)
      },
    },
    { name: 'about the browser', line: /in a browser of its own/ },
    { name: 'sign-in', line: /sign-in window/, asks: /./, act: async () => stopFor('sign-in') },
    {
      name: 'browser',
      line: /setUpBrowser/,
      asks: /whether to use it/,
      tools: ['setUpBrowser'],
      act: async () => {
        ask('browser', 'Shall Job Applier use a browser of its own for LinkedIn and forms?')
        await tool('setUpBrowser', { use: 'person' })
      },
    },
    {
      name: 'summary',
      line: /^Sum up what is saved/,
      asks: /whether it is right/,
      act: async ({ guide }) => {
        const summary = guide!.split('\n').find((line) => line.startsWith('Sum up'))!
        for (const part of Object.values(expected.search).flat())
          if (!summary.includes(part)) throw new Deviation(`The summary leaves out ${part}.`)
        ask('summary', summary.slice(summary.indexOf('Main résumé:')) + ' Is that right?')
      },
    },
    {
      name: 'paper',
      line: /Résumé paper|paper size/,
      asks: /confirm it or choose/,
      tools: ['saveResumePreferences'],
      act: async ({ resume }) => {
        if (resume?.paper) return
        const { input } = ask('paper', 'Which paper size do you want, Letter, A4 or both?')!
        await tool('saveResumePreferences', input)
      },
    },
    {
      name: 'moreResumes',
      line: /one main résumé is enough/,
      asks: /is enough/,
      act: async () => void ask('moreResumes', 'Is one main résumé enough, or do you need more?'),
    },
  ]
  const topicOf = (line: string) => topics.find((each) => each.line.test(line))

  /** Setup went somewhere that no invented person goes. */
  function stopFor(topic: string): never {
    throw new Deviation(`${persona.name} has no scripted answer for “${topic}”.`)
  }
  function same(what: string, actual: unknown, wanted: unknown) {
    try {
      assert.deepEqual(actual, wanted)
    } catch (error) {
      throw new Deviation(`Not as expected, ${what}: ${(error as Error).message}`)
    }
  }

  async function chooseResume() {
    ask('lookForResume', 'Where is your résumé? Or may Job Applier look for it?')
    const mine = persona.files.map(({ path }) => basename(path))
    const { files } = await tool<z.infer<typeof ResumeCandidates>>('findResumes', {}, (found) => {
      // Against a running app these can be the real files of whoever runs this.
      const theirs = home ? found.files.filter(({ path }) => path.startsWith(home + '/')) : []
      const others = found.files.length - theirs.length
      return { files: theirs.map(({ name }) => name), ...(others && { notShown: others }) }
    })
    const wanted = home && files.find(({ path }) => path === `${home}/${persona.resume}`)
    if (!wanted) {
      if (home) throw new Deviation(`findResumes does not list ${persona.resume}.`)
      const { text } = persona.files.find(({ path }) => path === persona.resume)!
      say('Assistant', 'Is one of the files I found your résumé?')
      say('Person', 'None of them. Here is the text.')
      return void (await tool('saveMainResume', { text }, (state: State) => ({ next: state.next })))
    }
    same('the files', files.map(({ name }) => name).sort(), mine.sort())
    ask(
      'resume',
      `The newest is ${files[0].name}. Is this the latest version you want to use?${
        files.length > 1
          ? ` I also found ${files
              .slice(1)
              .map(({ name }) => name)
              .join(', ')}.`
          : ''
      }`,
    )
    await tool('saveMainResume', { path: wanted.path })
  }

  /** Answers the app's waiting tasks, as the worker agents of an assistant that collects them do. */
  async function work() {
    const { tasks } = await request<z.infer<typeof ListTasksOutput>>('/assistant/tasks/list', {})
    for (const { taskId, kind } of tasks) {
      if (kind !== 'text') throw new Deviation(`Setup asks a worker for “${kind}”.`)
      const { claim } = await request<z.infer<typeof ClaimTaskOutput>>('/assistant/tasks/claim', {
        taskId,
        sessionId: caller.thread,
        worker: 'job-applier:worker',
      })
      if (!claim) continue
      const { claimToken, parts } = claim
      let { prompt } = claim
      for (let part = 2; part <= parts; part++) {
        const { next } = await request<z.infer<typeof ReadTaskPartOutput>>(
          '/assistant/tasks/part',
          { taskId, claimToken, part },
        )
        prompt += next?.prompt ?? ''
      }
      const answer = JSON.stringify(modelAnswer(persona, prompt))
      const { result, message } = await request<z.infer<typeof SubmitTaskOutput>>(
        '/assistant/tasks/submit',
        { taskId, claimToken, answer },
      )
      if (result !== 'accepted') throw new Deviation(`A task’s answer was not taken: ${message}`)
      say('Note', 'A worker answered a task about the résumé.')
    }
  }

  /** The topics of the guide in its own order, or a stop at whatever nobody scripted. */
  function plan({ guide, next }: State) {
    return (guide ?? '')
      .split('\n')
      .filter(Boolean)
      .flatMap((line) => {
        const topic = topicOf(line)
        const named = known.filter((name) => new RegExp(`\\b${name}\\b`).test(line))
        const tools = named.filter((name) => !topic?.tools?.includes(name))
        const questions = sentences(line).filter(asksSomething)
        const open = questions.filter((sentence) => !topic?.asks?.test(sentence))
        if (tools.length || open.length)
          throw new Deviation(
            `In step “${next}” the guide has something without a scripted answer${tools.length ? `, with ${tools.join(', ')}` : ''}: ${open.join(' ') || line}`,
          )
        return topic?.act ? [topic] : []
      })
  }

  const settled = new Set<string>()
  const read = async () =>
    (await request<{ result: State }>('/assistant/tools/call', { name: 'readOnboarding' })).result
  let state: State
  for (;;) {
    state = await read()
    const topic = plan(state).find(({ name }) => !settled.has(name))
    if (!topic) {
      if (state.complete) break
      throw new Deviation(
        `Everything the guide says was done, but setup still waits at “${state.next}”: ${state.guide}`,
      )
    }
    if ((await topic.act!(state)) !== 'wait') {
      settled.add(topic.name)
      continue
    }
    say('Assistant', 'Job Applier is reading your résumé. I will come back to it.')
    const { guide } = state
    await until(`“${topic.name}”`, async () => {
      await work()
      return (await read()).guide !== guide
    })
  }

  // A new conversation has settled nothing itself, and is asked for nothing.
  same('the guide in a new conversation', (await read()).guide, null)

  // What the person should have now.
  const main = await request<z.infer<typeof ReadMainThreadOutput>>('/assistant/thread/read', {
    caller,
  })
  same('the main thread', [main.isThisThread, main.mainThread?.assistant], [true, assistant])
  same('setup', [state.complete, state.next], [true, 'done'])
  same(
    'the main résumé',
    [state.resume?.file, state.resume?.reading, state.resume?.paper],
    [home ? basename(persona.resume) : 'Résumé.md', 'ready', expected.paper],
  )
  const { roles, locations, workplaces, keywords, exclude, queries } = state.search!
  same(
    'the job search',
    { roles, locations, workplaces, keywords, exclude, queries },
    { ...expected.search, queries: [] },
  )
  const priorities = await tool<z.infer<typeof SearchPriorities>>(
    'readSearchPriorities',
    {},
    ({ saved, skipped, weights }) => ({ saved, skipped, weights }),
  )
  same(
    'the ranking',
    [priorities.saved, priorities.skipped, priorities.weights],
    [!!expected.weights, !expected.weights, expected.weights],
  )
  const { resumes } = await tool<z.infer<typeof ResumeTree>>('listResumes', {}, (tree) =>
    tree.resumes.map(({ name, label, region }) => ({ name, label, region })),
  )
  same('that every résumé is a main one', [...new Set(resumes.map(({ label }) => label))], ['main'])
  same('LinkedIn', state.browser.linkedin, null)
  if (state.browser.use === 'background') throw new Deviation('A background browser is in use.')
  say('Note', `Setup of ${persona.name} is complete, and nothing was sent or connected.`)
  return { lines, called, state, thread: caller.thread }
}

/**
 * The assistants, by who can be simulated in an app that runs by itself: text work of one that
 * collects its tasks is answered here, and the other would start turns of its own.
 */
export const assistantIds = assistantApps.map(({ id }) => id)
export const collector = assistantApps.find(({ wokenBy }) => wokenBy === 'plugin')!

/** Why this app must be left alone, or null. `realData` and `folder` are resolved paths. */
export function refusal(url: string, folder: string | null, realData: string): string | null {
  if (!URL.canParse(url)) return 'Give the address of an app on this Mac.'
  const { protocol, hostname, port } = new URL(url)
  if (protocol !== 'http:' || !['127.0.0.1', 'localhost'].includes(hostname) || !port)
    return 'Give the address of an app on this Mac, with its port.'
  if (['7204', '7205'].includes(port)) return `Port ${port} is for the real data.`
  if (folder === realData || folder?.startsWith(realData + '/'))
    return 'This app has the real data.'
  return folder ? null : 'No simulated or release-candidate app is known at this address.'
}

/** Refuses an app that anybody has started to set up. */
export async function requireEmpty(post: Post) {
  const { status, body } = await post('/assistant/tools/call', { name: 'readOnboarding' })
  if (status !== 200) throw new Deviation(`The app did not say how far setup is (${status}).`)
  const { complete, resume, search, assistant } = (body as { result: State }).result
  if (complete) throw new Deviation('Setup is already complete in this app, so it is left alone.')
  if (resume || search) throw new Deviation('Setup was already started here, so it is left alone.')
  if (assistant && assistant !== collector.name)
    throw new Deviation(`This app uses ${assistant}, which would start real turns.`)
}
