export type Side = 'left' | 'right'
export type ComparisonMode = 'both' | Side
type Pair = { left: string; right: string; mode: ComparisonMode }

export const opposite = (side: Side): Side => (side === 'left' ? 'right' : 'left')

export function postingSide(pair: Pair): Side | undefined {
  if (pair.left === 'posting') return 'left'
  if (pair.right === 'posting') return 'right'
}

// Opening a step always starts on the document, even for previously saved layouts.
export function initialMode(pair: Pair): ComparisonMode {
  const side = postingSide(pair)
  return side ? opposite(side) : pair.mode
}

// Temporarily replace the reference pane without overwriting a saved A/B comparison.
export function withPosting<T extends Pair>(pair: T) {
  const side =
    postingSide(pair) ??
    (pair.mode === 'both' ? (pair.right.endsWith('-main') ? 'right' : 'left') : opposite(pair.mode))
  return { ...pair, [side]: 'posting', mode: 'both' as const }
}
