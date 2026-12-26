import { m } from '@/i18n/messages'

// The server answers 423 only when a preview copy refuses an action.
export const refusedInPreview = (error: unknown) =>
  error instanceof Error && 'status' in error && error.status === 423

/** Show the preview refusal in place of an action's own error text. */
export const problem = (error: unknown, fallback: ReturnType<typeof m.mac__previewRefused>) =>
  refusedInPreview(error) ? m.mac__previewRefused() : fallback

/** A preview opens no website, mail app or new browser window. */
export function leavesPreview(href: string, target: string, page: string) {
  const url = new URL(href, page)
  if (url.protocol === 'blob:' || url.protocol === 'data:') return false
  return target === '_blank' || url.origin !== new URL(page).origin
}
