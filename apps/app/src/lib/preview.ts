import { asI18n, m } from '@/i18n/messages'

// The server answers 423 only when a preview copy refuses an action.
export const refusedInPreview = (error: unknown) =>
  error instanceof Error && 'status' in error && error.status === 423

// And 410 only when the tracker has a job whose posting details are gone.
export const postingMissing = (error: unknown) =>
  error instanceof Error && 'status' in error && error.status === 410

/** Show a refusal that has words of its own in place of an action's error text. */
export const problem = (error: unknown, fallback: ReturnType<typeof m.mac__previewRefused>) =>
  refusedInPreview(error)
    ? m.mac__previewRefused()
    : postingMissing(error)
      ? m.job__postingMissing()
      : fallback

/**
 * What went wrong, for the person: the server's own sentence when it refused for a reason, or that
 * nothing answered. Its other errors were not written to be read here, so `fallback` stands in.
 */
export function whatFailed(error: unknown, fallback: ReturnType<typeof m.mac__previewRefused>) {
  const refused =
    error instanceof Error &&
    ['BadRequestError', 'ConflictError', 'UnprocessableContentError'].includes(error.name)
  if (refused && error.message) return asI18n(error.message)
  return error instanceof TypeError ? m.settings__noAnswer() : problem(error, fallback)
}

/** A preview opens no website, mail app or new browser window. */
export function leavesPreview(href: string, target: string, page: string) {
  const url = new URL(href, page)
  if (url.protocol === 'blob:' || url.protocol === 'data:') return false
  return target === '_blank' || url.origin !== new URL(page).origin
}
