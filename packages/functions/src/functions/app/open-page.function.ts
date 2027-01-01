import type { z } from 'zod'
import { BadRequestError, NotFoundError } from '#pikku/error'
import { pikkuSessionlessFunc, pikkuSubscribeFunc } from '#pikku/function'
import {
  AnswerOpenPageInput,
  AnswerOpenPageOutput,
  FollowOpenPageInput,
  OpenPageInput,
  OpenPageOutput,
} from '../../schemas/app/open-page.schemas.js'
import { pageAt, placeOf, places } from '../../services/open-pages.js'

const busyWith = {
  unsaved: 'has changes there that are not saved yet',
  typing: 'is in a text field there',
  dialog: 'has a dialog or panel open there',
}

export const openPage = pikkuSessionlessFunc({
  mcp: true,
  description:
    'Show one page of the app in the window the person already has open, for example finished work they should review. It stays behind other windows and takes no focus. Use this, never mouse or screen control. It answers with what the window then shows, so no screenshot is needed: only `open` means that it shows what you asked for. If the person is busy there, they get a notice with a button instead. When no window is open nothing happens, now or later.',
  auth: false,
  input: OpenPageInput,
  output: OpenPageOutput,
  func: async (
    { openPages, eventHub },
    { page, jobId, focus },
    { rpc },
  ): Promise<z.infer<typeof OpenPageOutput>> => {
    const place = places[page]
    if (place.job && !jobId) throw new BadRequestError(`The page ${page} needs a jobId.`)
    if (!place.job && jobId)
      throw new BadRequestError(`The page ${page} is not about one job. Leave out jobId.`)
    if (focus !== undefined && !place.focus?.test(focus))
      throw new BadRequestError(`The page ${page} cannot land on this focus.`)
    const { jobs } = await rpc.invoke('readJobTracker', {})
    const named = (id: string | null | undefined) => jobs.find((job) => job.id === id)
    const job = named(jobId)
    if (jobId && !job) throw new NotFoundError('No such job in the tracker.')
    if (job && !job.downloaded)
      throw new BadRequestError('This job’s posting is not downloaded yet, so it has no pages.')

    const answer = await openPages.ask(eventHub, {
      ...placeOf(page, jobId, focus),
      page,
      about: job ? `${job.company} · ${job.title}` : null,
    })
    if (!answer)
      return {
        state: 'none',
        message:
          'No page of the app is open, or none answered in time. Nothing was opened, and this request will not be carried out later.',
        host: null,
        busy: null,
        shows: null,
      }
    const { host, shows } = answer
    if (!shows)
      return {
        state: 'unanswered',
        message:
          'An open page took the request but did not say in time what it shows. It may still have opened the page.',
        host,
        busy: null,
        shows: null,
      }
    const at = pageAt(shows)
    const on = named(shows.jobId)
    const there = at === page && (!jobId || shows.jobId === jobId)
    return {
      state: shows.busy ? 'offered' : there ? 'open' : 'other',
      message: shows.busy
        ? `The person ${busyWith[shows.busy]}, so the page stayed as it was. It shows a notice with a button to open what you asked for.`
        : there
          ? 'The page is open. The person may still have another app in front of it.'
          : 'The page did not get there. `shows` says what it shows instead.',
      host,
      busy: shows.busy,
      shows: {
        page: at,
        jobId: shows.jobId,
        title: on?.title ?? null,
        company: on?.company ?? null,
        heading: shows.heading,
      },
    }
  },
})

/** What an open page listens to. Nothing is kept for a page that was not listening. */
export const followOpenPage = pikkuSubscribeFunc<
  z.infer<typeof FollowOpenPageInput>,
  `open-page:${string}`
>({
  description: 'Lets an open page of the app hear which page the main thread wants to show.',
  auth: false,
  func: async (_services, input) => `open-page:${FollowOpenPageInput.parse(input).host}`,
})

export const answerOpenPage = pikkuSessionlessFunc({
  description: 'Lets one open page take a request to show a page, and say what it shows then.',
  auth: false,
  input: AnswerOpenPageInput,
  output: AnswerOpenPageOutput,
  func: async ({ openPages }, { id, shows }) => ({ yours: openPages.answer(id, shows) }),
})
