import { ConflictError } from '#pikku/error'
import { pikkuSessionlessFunc } from '#pikku/function'
import { bindThread, releaseThread } from '../../job-applier/lead-feed.js'
import { leadHost } from '../../job-applier/storage.js'
import { nextRun } from '../../lib/start-once.js'
import { refuseInPreview } from '../../lib/preview.js'
import { chosenProvider, providerFor } from '../../providers/registry.js'
import { assistantById, installedAssistants, isInstalled } from '../../providers/detect.js'
import { chooseAssistant, declineThread, setUnasked } from '../../providers/settings.js'
import { checkRun, connectTools, readSetup } from '../../providers/setup.js'
import { postSetup, setUpFromTerminal } from '../../providers/terminal-setup.js'
import {
  AssistantLook,
  NoProviderInput,
  ProviderKey,
  SetupInput,
  SetupView,
  TerminalSetup,
  TerminalSetupInput,
} from '../../schemas/providers/provider.schemas.js'

export const pickTextProvider = pikkuSessionlessFunc({
  description: 'Say which assistant this run belongs to. The run keeps it to the end.',
  input: NoProviderInput,
  output: ProviderKey,
  func: async () => ({ provider: chosenProvider() }),
})

export const lookAtAssistant = pikkuSessionlessFunc({
  description: 'Check that an installed assistant opens and is signed in, before any task.',
  input: ProviderKey,
  output: AssistantLook,
  func: async ({ kysely }, { provider: id }) => {
    const app = assistantById(id)
    if (app && !isInstalled(app)) return { problem: 'not_installed' as const }
    const provider = await providerFor(kysely, 'text', id)
    const blocker = (await provider.blocker?.()) ?? null
    if (blocker) return { problem: blocker }
    const status = await provider.status(AbortSignal.timeout(20_000))
    if (!status.launches) return { problem: 'cannot_open' as const }
    // An assistant that collects its tasks shows its sign-in only by answering one.
    if (!status.collector && !status.signedIn) return { problem: 'signed_out' as const }
    return { problem: null }
  },
})

export const setUpAssistant = pikkuSessionlessFunc({
  description: 'Read what setup needs next, save the person’s choice or start a check.',
  auth: false,
  input: SetupInput,
  output: SetupView,
  func: async ({ kysely, workflowService }, input, { rpc }) => {
    const { choose, check, withoutThread, releaseThread: release, connect, disconnect } = input
    if (Object.values(input).some((value) => value !== undefined)) refuseInPreview()
    const services = { kysely, workflowService }
    for (const id of [connect, disconnect]) {
      const app = id && assistantById(id)
      if (!id) continue
      if (!app || !isInstalled(app))
        throw new ConflictError(
          'The app of this assistant is not installed. Install it, then try again.',
        )
      await connectTools(services, id, id === connect)
    }
    if (choose) chooseAssistant(choose)
    if (release) await releaseThread(kysely)
    if (withoutThread) declineThread(withoutThread)
    if (input.unasked !== undefined) setUnasked(input.unasked)
    if (check) {
      const app = assistantById(check)
      if (check !== 'all' && !(app && isInstalled(app)))
        throw new ConflictError(
          'The app of this assistant is not installed. Install it, then try again.',
        )
      const { assistants } = await readSetup(services)
      const waiting = installedAssistants().filter(
        ({ id }) => assistants.find((each) => each.id === id)?.state === 'unchecked',
      )
      for (const { id } of check === 'all' ? waiting : [app!]) {
        const next = await nextRun(services, { ...checkRun(id), again: 'when-finished' })
        if (!next.start) continue
        try {
          await rpc.startWorkflow('checkAssistant', { provider: id }, next.start)
        } catch (error) {
          if (!(await workflowService?.getRun(next.runId))) throw error
        }
      }
    }
    return readSetup(services)
  },
})

export const setUpInTerminal = pikkuSessionlessFunc({
  description: 'Return the next setup question from the running app, or answer it.',
  input: TerminalSetupInput,
  output: TerminalSetup,
  func: async ({ kysely }, input) => {
    const { api, environment } = leadHost()
    return setUpFromTerminal(input, {
      post: postSetup(api),
      // The person just said yes to the question about this thread.
      bind: async (choice) => {
        await bindThread(kysely, { ...choice, replace: true })
      },
      environment,
    })
  },
})
