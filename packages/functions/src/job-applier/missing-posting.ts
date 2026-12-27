import { addError, PikkuError } from '#pikku/error'

const message =
  'This job’s posting was not found. Ask your assistant to save the posting details again.'

/** The tracker has a job and the catalog file does not. Its own status tells it from a failure. */
export class MissingPostingError extends PikkuError {
  constructor() {
    super(message)
  }
}
addError(MissingPostingError, { status: 410, message })
