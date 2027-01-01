/** Where a field stands on its printed line, and the template's text between it and the one before. */
export type Place = {
  first: boolean
  last: boolean
  gap: string
  wide: boolean
  /** The bullet it is in, as the template has it. */
  bullet?: number
}
export type Places = ReadonlyMap<string, Place>

/** Whether a field was added by the person. It starts a bullet, and is named after the field before. */
export const isInserted = (field: unknown) => /^t\d+b\d+$/.test(String(field))
const placeOf = (places: Places, field: unknown) => places.get(String(field).split('b')[0])
/** Whether a field goes on with the line of the one before it. */
export const goesOn = (places: Places, field: unknown) =>
  !isInserted(field) && placeOf(places, field)?.first === false
/** Whether the template has both fields in one bullet. */
export function sameBullet(places: Places, a: unknown, b: unknown) {
  const bullet = placeOf(places, a)?.bullet
  return bullet !== undefined && bullet === placeOf(places, b)?.bullet
}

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
