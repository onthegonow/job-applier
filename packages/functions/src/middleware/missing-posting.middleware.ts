import { addError, PikkuError } from '#pikku/error'
import { addHTTPMiddleware, pikkuMiddleware } from '#pikku/middleware'

/** Its own status, so that every page can tell it from a failure. */
export class MissingPostingError extends PikkuError {}
addError(MissingPostingError, {
  status: 410,
  message: 'This job’s posting details are missing. Ask your assistant to fetch the posting again.',
})

/** What `loadJob` throws when the tracker has a job and the catalog file does not. */
const absent = 'Job is absent from the local Opportunity Scout catalog.'

const missingPosting = pikkuMiddleware({
  name: 'missingPosting',
  description: 'Answers that a job’s posting details are missing, instead of with a server error.',
  func: async (_services, _wire, next) => {
    try {
      await next()
    } catch (error) {
      if (error instanceof Error && error.message === absent) throw new MissingPostingError()
      throw error
    }
  },
})

addHTTPMiddleware('*', [missingPosting])
