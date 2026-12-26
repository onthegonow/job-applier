import type { z } from 'zod'
import type { InterviewItem, Quote, Transcript } from './interview.schemas.js'

/** Lets through only what the transcript can back up, word for word. */
export function checkExtraction(
  t: z.infer<typeof Transcript>,
  raw: InterviewItem[],
): { items: InterviewItem[]; dropped: number } {
  const segments = new Map(t.segments.map((s) => [s.id, s.text]))
  const real = (quotes: z.infer<typeof Quote>[]) =>
    quotes.filter((q) => q.text.trim() && segments.get(q.segmentId)?.includes(q.text))
  const items = raw.flatMap((item): InterviewItem[] => {
    const quotes = real(item.quotes)
    if (!quotes.length) return []
    const answered = item.answer ? real(item.answer.quotes) : []
    if (item.answer && answered.length)
      return [{ ...item, quotes, answer: { ...item.answer, quotes: answered } }]
    // With no quote to show, "you did not answer" would be a claim too. Say it was not captured.
    const parts = item.parts.map((part) =>
      part.state === 'unanswered' ? part : { ...part, state: 'not_captured' as const },
    )
    return [{ ...item, quotes, parts, answer: null }]
  })
  return { items, dropped: raw.length - items.length }
}
