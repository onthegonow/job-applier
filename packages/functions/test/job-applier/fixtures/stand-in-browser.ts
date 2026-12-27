import { browserSteps } from '../../../src/job-applier/browser-steps.js'
import type { TaskRequest } from '../../../src/providers/contract.js'
import type { StepServices } from '../../../src/providers/task-steps.js'
import type { BackgroundBrowser, Control, Leave } from '../../../src/services/background-browser.js'
import { NeedsPerson } from '../../../src/services/background-browser.js'

const plain: Control = {
  role: 'button',
  names: [],
  href: null,
  newTab: false,
  leaves: false,
  submits: false,
  posts: false,
  typed: false,
}

/** Real rules and records with a made-up page: `did` lists what would have reached the page. */
export function standInBrowser(
  services: StepServices,
  kind: 'form' | 'outreach',
  request: TaskRequest<unknown>,
) {
  const did: string[] = []
  const once = new Set<string>()
  let control = plain
  const browser = {
    inUse: async () => true,
    async open({ goes }: Leave, url: string) {
      if (!goes(url)) throw new NeedsPerson('tab')
      did.push('open ' + url)
    },
    describe: async () => control,
    click: async () => void did.push('click ' + control.names[0]),
    set: async (_: Leave, _ref: number, value: string) => void did.push('set ' + value),
    attach: async () => void did.push('attach'),
    once: (_: Leave, key: string) => !once.has(key) && !!once.add(key),
  } as unknown as BackgroundBrowser
  const context = { run: 'run', kind, inner: request.steps!.context }
  return {
    did,
    async call(name: string, input: unknown, on: Partial<Control> = {}) {
      control = { ...plain, ...on }
      const answer = await browserSteps.answer(
        { ...services, backgroundBrowser: browser },
        context,
        {
          name,
          input,
        },
      )
      return (answer ?? {}) as {
        refused?: string
        stop?: boolean
        blocked?: string
      }
    },
  }
}
