export type Side = 'left' | 'right'
export type ComparisonMode = 'both' | Side
type Pair = { left: string; right: string; mode: ComparisonMode }

export const opposite = (side: Side): Side => (side === 'left' ? 'right' : 'left')

export function postingSide(pair: Pair): Side | undefined {
  if (pair.left === 'posting') return 'left'
  if (pair.right === 'posting') return 'right'
}

/** `default` until the person changes the layout of a job. Layouts saved before this do not count. */
export const views = ['default', 'both', 'left', 'right'] as const

/** How a job opens: the posting on the left and the document on the right, or as it was left. */
export function openingPair<T extends Pair>(pair: T, view: (typeof views)[number]) {
  if (view !== 'default') return { ...pair, mode: view }
  const side = postingSide(pair)
  const main = pair.mode === 'both' && pair.right.endsWith('-main')
  const document = side ? opposite(side) : pair.mode === 'both' ? 'right' : pair.mode
  return {
    ...pair,
    left: 'posting' as const,
    right: pair[main ? 'left' : document],
    mode: 'both' as const,
  }
}

// Temporarily replace the reference pane without overwriting a saved A/B comparison.
export function withPosting<T extends Pair>(pair: T) {
  const side =
    postingSide(pair) ??
    (pair.mode === 'both' ? (pair.right.endsWith('-main') ? 'right' : 'left') : opposite(pair.mode))
  return { ...pair, [side]: 'posting', mode: 'both' as const }
}
