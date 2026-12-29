import type { JSONValue } from '@pikku/core/utils'
import { ConflictError } from '#pikku/error'
import { pikkuSessionlessFunc } from '#pikku/function'
import { browseForMain, mainTools } from '../../job-applier/browser-steps.js'
import {
  BrowseInput,
  BrowseOutput,
  BrowserSetupInput,
} from '../../job-applier/browser-setup.schemas.js'
import { nextStep } from '../../job-applier/onboarding.js'
import { BrowserSetupStep } from '../../job-applier/onboarding.schemas.js'
import { jobApplierPaths } from '../../job-applier/storage.js'
import { refuseInPreview } from '../../lib/preview.js'
import { shareTaskBrowser } from '../../job-applier/use-browser.js'

export const setUpBrowser = pikkuSessionlessFunc({
  mcp: true,
  description:
    'Read or change which browser does LinkedIn work and form filling. With `use: background` Job Applier runs its own browser out of sight, where the person signs in to LinkedIn once: `signIn` opens that window, and only the person types there. `linkedin` says whether it is signed in. While that sign-in is over, LinkedIn work goes on in the person’s own browser by itself; `personProblem` says that this one cannot do it either, and `retryPerson` tries it again once the person says it is ready. During setup, `guide` says what comes next. Change it only when the person says so.',
  auth: false,
  input: BrowserSetupInput,
  output: BrowserSetupStep,
  func: async (
    { kysely, workflowService, backgroundBrowser: browser },
    { use, signIn, check, retryPerson },
  ) => {
    if (use || signIn || check || retryPerson) refuseInPreview()
    const { browser: installed } = await browser.state()
    if ((use === 'background' || signIn || check) && !installed)
      throw new ConflictError('Install Google Chrome or Brave first.')
    if (use) {
      await browser.choose(use)
      await shareTaskBrowser(kysely)
    }
    if (retryPerson) await browser.retryPerson()
    if ((signIn || check) && !(await browser.inUse()))
      throw new ConflictError('Choose Job Applier’s own browser first.')
    try {
      if (signIn) await browser.signIn()
      if (check) await browser.check()
    } catch (error) {
      throw new ConflictError('The background browser did not answer. Try again.', { cause: error })
    }
    return {
      ...(await browser.state()),
      ...(await nextStep(kysely, jobApplierPaths(), workflowService)),
    }
  },
})

export const browseInBackground = pikkuSessionlessFunc({
  mcp: true,
  description:
    'Read job listings in Job Applier’s own background browser, in a tab of the main thread’s own. Use it to read a listing the person asks about, while `setUpBrowser` says `use: background`. To look for jobs, use startJobSearch instead. Call it without a name to list its calls. It only reads and saves listings: it never sends, applies or signs in.',
  auth: false,
  input: BrowseInput,
  output: BrowseOutput,
  func: async ({ kysely, catalogSheets, backgroundBrowser }, { name, input = {} }) => {
    if (!name) return { answer: { calls: mainTools as JSONValue } }
    refuseInPreview()
    const services = { kysely, catalogSheets, backgroundBrowser }
    return { answer: (await browseForMain(services, { name, input })) as JSONValue }
  },
})
