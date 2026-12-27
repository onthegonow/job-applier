import { m } from '@/i18n/messages'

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

/** A preview opens no website, mail app or new browser window. */
export function leavesPreview(href: string, target: string, page: string) {
  const url = new URL(href, page)
  if (url.protocol === 'blob:' || url.protocol === 'data:') return false
  return target === '_blank' || url.origin !== new URL(page).origin
}
