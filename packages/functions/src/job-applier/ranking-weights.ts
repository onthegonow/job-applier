// Shared with the settings page, which shows the weights before they are saved. So it imports
// nothing from the server.
import { factors, type Factor, type Ranking, type Weights } from './search-priorities.schemas.js'

/**
 * Brings points to whole numbers that add up to 100. Each is rounded down, and the points left go
 * to the largest remainders. Of equal ones, the heavier factor comes first, then `factors` decides.
 * Points that are all 0 give null.
 */
export function normalized(points: Weights): Weights | null {
  const sum = factors.reduce((all, factor) => all + points[factor], 0)
  if (!sum) return null
  const exact = factors.map((factor) => {
    const value = (points[factor] * 100) / sum
    // Equal shares can differ in their last digits, which must not decide anything.
    const whole = Math.floor(value + 1e-6)
    return { factor, value, whole, remainder: Math.round((value - whole) * 1e6) }
  })
  const weights = Object.fromEntries(exact.map(({ factor, whole }) => [factor, whole])) as Weights
  const rest = 100 - factors.reduce((all, factor) => all + weights[factor], 0)
  const byRemainder = [...exact].sort((a, b) => b.remainder - a.remainder || b.value - a.value)
  for (const { factor } of byRemainder.slice(0, rest)) weights[factor]++
  return weights
}

/**
 * The weights of an order. Of n factors that count, the first gets n points, the next n - 1, and
 * the last 1. Tied factors share the average of their places. A factor that is left out gets 0.
 * So five factors without a tie weigh 33, 27, 20, 13 and 7.
 */
export function orderWeights(order: Ranking['order']): Weights | null {
  const points = Object.fromEntries(factors.map((factor) => [factor, 0])) as Record<Factor, number>
  let left = order.flat().length
  for (const tied of order) {
    for (const factor of tied) points[factor] = left - (tied.length - 1) / 2
    left -= tied.length
  }
  return normalized(points)
}
