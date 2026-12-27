import { addError, PikkuError } from '#pikku/error'

// The window has its own words for this status. These are for the assistant.
const message =
  'This job’s posting was not found. Save its details with addJob first, then try again.'

/** The tracker has a job and the catalog file does not. Its own status tells it from a failure. */
export class MissingPostingError extends PikkuError {
  constructor() {
    super(message)
  }
}
addError(MissingPostingError, { status: 410, message })

const archiveMessage =
  'This job’s saved posting is missing or damaged. Ask your assistant to save the posting details again.'

/** The job is known, but its saved page is gone or is not where the app keeps such pages. */
export class PostingArchiveError extends PikkuError {
  constructor() {
    super(archiveMessage)
  }
}
addError(PostingArchiveError, { status: 410, message: archiveMessage })
