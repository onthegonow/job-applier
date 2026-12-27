import type { z } from 'zod'
import type {
  AssistantProblem,
  AssistantView,
  SetupInput,
  SetupView,
  TerminalSetup,
  TerminalSetupInput,
} from '../functions/providers/provider.schemas.js'
import { isThread } from '../job-applier/lead-feed.js'

// Setup for an agent that asks its user. It talks to the running app, which owns the data, and
// binds the main thread as the lead command does.
type View = z.infer<typeof AssistantView>
type Setup = z.infer<typeof SetupView>

type Deps = {
  post: (body: z.infer<typeof SetupInput>) => Promise<Setup>
  bind: (choice: { assistant: string; thread: string; automation?: string }) => Promise<void>
  environment: Record<string, string | undefined>
}

export const postSetup =
  (api: string, request: typeof fetch = fetch): Deps['post'] =>
  async (body) => {
    if (!/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?(\/api)?$/.test(api))
      throw new Error('Expected a local address.')
    const response = await request(api + '/assistant/setup', {
      method: 'POST',
      headers: { Origin: new URL(api).origin, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      redirect: 'error',
      signal: AbortSignal.timeout(30_000),
    }).catch(() => {
      throw new Error('Job Applier is not running. Open it, then run this again.')
    })
    const answer = (await response.json().catch(() => ({}))) as Setup & { message?: string }
    if (!response.ok) throw new Error(answer.message ?? 'Setup failed: ' + response.status)
    return answer
  }

function fix(app: View, code: z.infer<typeof AssistantProblem>): string {
  const { name, download, resumeAt } = app
  switch (code) {
    case 'not_installed':
      return `The ${name} app is not installed. Get it from ${download}.`
    case 'cannot_open':
      return `${name} is installed but did not start. Open it once, finish any update, then check again.`
    case 'signed_out':
      return `${name} is signed out. Open the app, sign in with your subscription, then check again.`
    case 'preview':
      return `This is a preview copy of Job Applier, which is cut off from ${name}. Open the installed app instead.`
    case 'no_plugin':
      return `${name} works for Job Applier only with its plugin. Should Job Applier install it there?`
    case 'no_thread':
      return `Choose a main thread in the ${name} app first.`
    case 'old_plugin':
      return `The main ${name} thread runs an older Job Applier plugin. Update the plugin in ${name}, then start a new chat there and make it the main thread.`
    case 'not_listening':
      return `The main ${name} thread is busy or not listening. Send it any message, then check again.`
    case 'quota':
      return resumeAt
        ? `${name} has reached its usage limit until ${new Date(resumeAt).toLocaleString()}.`
        : `${name} has reached its usage limit. Check again after it resets.`
    case 'timeout':
      return `${name} did not answer in time. Open the app, then check again.`
    default:
      return `${name} did not complete the test task. Open the app, then check again.`
  }
}

const connect = 'Connect tools'
/** What the assistant is without. Writing works all the same. */
const lacks = ({ name, missing, tools }: View) => [
  ...(missing.browser
    ? [`${name} could not use the browser in its last browser task. Connect its browser extension.`]
    : []),
  ...(missing.mail
    ? [`${name} could not read mail in its last mail task. Connect Gmail in the ${name} app.`]
    : []),
  ...(tools && tools !== 'connected'
    ? [
        `${name} does not have this copy's plugin, which gives the main thread Job Applier's tools. Ask your user whether to install it in ${name}, and on a yes repeat this with the answer “${connect}”.`,
      ]
    : []),
]

const check = 'Check again'

function question(setup: Setup): Pick<z.infer<typeof TerminalSetup>, 'question' | 'answers'> {
  const { assistants, about, next, unreadable } = setup
  const app = assistants.find(({ id }) => id === about)
  const others = assistants.filter((each) => each.installed && each.id !== about)
  const names = others.map(({ name }) => name)
  switch (next) {
    case 'install':
      return {
        question: app
          ? fix(app, 'not_installed')
          : assistants.map((each) => fix(each, 'not_installed')).join(' ') +
            ' One of them is enough. Job Applier can be used without it to look at your data.',
        answers: names,
      }
    case 'choose':
      return {
        question:
          (unreadable ? 'The saved settings could not be read. ' : '') +
          `Which should Job Applier use, ${names.join(' or ')}?`,
        answers: names,
      }
    case 'check':
    case 'wait':
      return {
        question: `Checking ${app!.name} with one tiny task. Run this again in a few seconds.`,
        answers: names,
      }
    case 'fix':
      return {
        question: fix(app!, app!.problem ?? 'check_failed'),
        answers: [app!.problem === 'no_plugin' ? connect : check, ...names],
      }
    case 'thread':
      return {
        question: 'Should this thread be your main job application manager?',
        answers: ['Yes', 'No'],
      }
    case 'done':
      return {
        question: `Job Applier uses ${app!.name}. Next, call the app’s tool readOnboarding and follow its guide until it is complete.`,
        answers: names,
      }
  }
}

/** What is still missing to bind this thread, or null once it is bound. */
async function bindAsked(
  app: View,
  { thread, automation }: z.infer<typeof TerminalSetupInput>,
  { bind, environment }: Deps,
): Promise<string | null> {
  // Only the yes is consent. The variable just says which thread was asked.
  const id = thread ?? environment[app.threadVariable]
  if (!isThread(id))
    return `This command cannot tell which ${app.name} thread it runs in. Repeat the answer with --thread and that thread's ID.`
  const heartbeat = app.wokenBy === 'heartbeat' ? automation?.trim() : undefined
  if (app.wokenBy === 'heartbeat' && !heartbeat)
    return `Create a 15-minute heartbeat for thread ${id} as INBOX-WORKFLOW.md describes, then repeat the answer with --automation and the heartbeat's ID.`
  await bind({ assistant: app.id, thread: id, automation: heartbeat })
  return null
}

export async function setUpFromTerminal(
  input: z.infer<typeof TerminalSetupInput>,
  deps: Deps,
): Promise<z.infer<typeof TerminalSetup>> {
  let setup = await deps.post({})
  let missing: string | null = null
  const answer = input.answer?.trim().toLowerCase()
  if (answer) {
    const app = setup.assistants.find(({ id }) => id === setup.about)
    const named = setup.assistants.find(
      ({ id, name }) => answer === id || answer === name.toLowerCase(),
    )
    const lacking = setup.assistants.find(
      ({ installed, tools }) => installed && tools && tools !== 'connected',
    )
    if (lacking && answer === connect.toLowerCase())
      setup = await deps.post({ connect: lacking.id })
    else if (named) setup = await deps.post({ choose: named.id })
    else if (app && answer === check.toLowerCase()) setup = await deps.post({ check: app.id })
    else if (app && setup.next === 'thread' && /^(yes|no)$/.test(answer)) {
      if (answer === 'no') setup = await deps.post({ withoutThread: app.id })
      else missing = await bindAsked(app, input, deps)
      if (answer === 'yes' && !missing) setup = await deps.post({})
    } else throw new Error('That does not answer the current question: ' + question(setup).question)
  }
  if (setup.next === 'check') setup = await deps.post({ check: setup.about! })
  const { next, chosen, assistants } = setup
  const { question: asked, answers } = question(setup)
  return {
    next,
    question: missing ?? asked,
    answers,
    chosen: assistants.find(({ id }) => id === chosen)?.name ?? null,
    assistants: assistants.map((each) => ({
      name: each.name,
      state: [each.problem ? fix(each, each.problem) : each.state, ...lacks(each)].join(' '),
    })),
  }
}
