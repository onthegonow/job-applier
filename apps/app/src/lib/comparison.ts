export type Side = 'left' | 'right'
export type ComparisonMode = 'both' | Side
type Pair = { left: string; right: string; mode: ComparisonMode }

export const opposite = (side: Side): Side => (side === 'left' ? 'right' : 'left')

export function postingSide(pair: Pair): Side | undefined {
  if (pair.left === 'posting') return 'left'
  if (pair.right === 'posting') return 'right'
}

/** What is open of a document and its job posting. */
export type Shown = 'both' | 'document' | 'posting'
export type PostingView = { shown: Shown; side: Side }

/** What a pair shows, if the posting is part of it. */
export function shownOf(pair: Pair): Shown | undefined {
  const side = postingSide(pair)
  if (!side) return
  if (pair.mode === 'both') return 'both'
  return pair.mode === side ? 'posting' : 'document'
}

/** A document and its posting, as the person likes to see them. */
export function placed<T extends string>(document: T, { shown, side }: PostingView) {
  return {
    left: side === 'left' ? ('posting' as const) : document,
    right: side === 'left' ? document : ('posting' as const),
    mode: shown === 'both' ? shown : shown === 'posting' ? side : opposite(side),
  }
}

/** For a link to something in the document, which then has to be open. */
export const withDocument = (view: PostingView): PostingView =>
  view.shown === 'posting' ? { ...view, shown: 'both' } : view

/**
 * How a job opens: the document beside its posting, in the view that holds for every job. Two
 * résumés that the person set side by side for this job stay as they were left.
 */
export function openingPair<T extends Pair>(pair: T, view: PostingView, compared: boolean) {
  const side = postingSide(pair)
  if (!side && compared) return pair
  const main = pair.mode === 'both' && pair.right.endsWith('-main')
  const document = side ? opposite(side) : pair.mode === 'both' ? 'right' : pair.mode
  return placed<T['left'] | T['right']>(pair[main ? 'left' : document], view)
}

// Temporarily replace the reference pane without overwriting a saved A/B comparison.
export function withPosting<T extends Pair>(pair: T) {
  const side =
    postingSide(pair) ??
    (pair.mode === 'both' ? (pair.right.endsWith('-main') ? 'right' : 'left') : opposite(pair.mode))
  return { ...pair, [side]: 'posting', mode: 'both' as const }
}
