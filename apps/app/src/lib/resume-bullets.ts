// Treat suffixes as decimal fractions between the template field and the next
// template field. String order equals document order, even after repeated splits.
export function nextBulletKey(current: string, following?: string) {
  const [base, lower = ''] = current.split('b')
  const upper = following?.startsWith(base + 'b') ? following.slice(base.length + 1) : ''
  const width = Math.max(lower.length, upper.length) + 1
  const left = BigInt(lower.padEnd(width, '0'))
  const right = upper ? BigInt(upper.padEnd(width, '0')) : 10n ** BigInt(width)
  return base + 'b' + ((left + right) / 2n).toString().padStart(width, '0').replace(/0+$/, '')
}

export function splitBullet(node: HTMLElement) {
  const selection = node.ownerDocument.getSelection()
  if (!selection?.rangeCount) return
  const range = selection.getRangeAt(0)
  if (!node.contains(range.commonAncestorContainer)) return
  const before = range.cloneRange()
  before.selectNodeContents(node)
  before.setEnd(range.startContainer, range.startOffset)
  const after = range.cloneRange()
  after.selectNodeContents(node)
  after.setStart(range.endContainer, range.endOffset)
  return [before.toString(), after.toString()] as const
}
