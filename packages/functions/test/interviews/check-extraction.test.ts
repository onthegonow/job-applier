import { test } from 'node:test'
import assert from 'node:assert/strict'
import { checkExtraction } from '../../src/interviews/check-extraction.js'
import { InterviewItem, Quote } from '../../src/interviews/interview.schemas.js'
import { parseTranscriptText } from '../../src/interviews/transcript-text.js'

const transcript = parseTranscriptText(
  'c.txt',
  [
    'Alex: How did you measure the launch, and what did it cost?',
    'Sam: We tracked week-one use.',
    'Alex: The role needs someone who has run enterprise pricing.',
  ].join('\n'),
)
const item = (patch: Partial<InterviewItem> = {}): InterviewItem => ({
  id: 'q1',
  type: 'question',
  text: 'How the launch was measured and what it cost',
  quotes: [{ segmentId: 0, text: 'How did you measure the launch' }],
  parts: [
    { text: 'Measure', state: 'answered' },
    { text: 'Cost', state: 'unanswered' },
  ],
  answer: { summary: 'Week-one use', quotes: [{ segmentId: 1, text: 'tracked week-one use' }] },
  speakerInferred: false,
  ...patch,
})

void test('exact quotes keep a half answered question as it is', () => {
  const raw = [item()]
  assert.deepEqual(checkExtraction(transcript, raw), { items: raw, dropped: 0 })
  assert.equal(InterviewItem.safeParse(raw[0]).success, true)
  assert.equal(Quote.safeParse({ segmentId: 0, text: '' }).success, false)
})

void test('an invented quote, a wrong segment or an unknown segment drops the item', () => {
  const raw = [
    item({ quotes: [{ segmentId: 0, text: 'how did you know it worked' }] }),
    item({ quotes: [{ segmentId: 1, text: 'How did you measure the launch' }] }),
    item({ quotes: [{ segmentId: 99, text: 'How did you measure the launch' }] }),
    item({ quotes: [{ segmentId: 0, text: ' ' }] }),
  ]
  assert.deepEqual(checkExtraction(transcript, raw), { items: [], dropped: 4 })
})

void test('only the valid quotes of a kept item remain', () => {
  const [kept] = checkExtraction(transcript, [
    item({
      quotes: [
        { segmentId: 0, text: 'invented' },
        { segmentId: 0, text: 'what did it cost?' },
      ],
    }),
  ]).items
  assert.deepEqual(kept.quotes, [{ segmentId: 0, text: 'what did it cost?' }])
})

void test('an answer without a real quote is removed and nothing stays answered', () => {
  const invented = { summary: 'Cheap', quotes: [{ segmentId: 1, text: 'it cost very little' }] }
  const parts = [
    { text: 'a', state: 'answered' as const },
    { text: 'b', state: 'partial' as const },
    { text: 'c', state: 'unanswered' as const },
    { text: 'd', state: 'not_captured' as const },
  ]
  for (const answer of [invented, null]) {
    const [kept] = checkExtraction(transcript, [item({ answer, parts })]).items
    assert.equal(kept.answer, null)
    assert.deepEqual(
      kept.parts.map((p) => p.state),
      ['not_captured', 'not_captured', 'unanswered', 'not_captured'],
    )
  }
})

void test('a requirement that was never answered is kept', () => {
  const raw = item({
    id: 'r1',
    type: 'requirement',
    quotes: [{ segmentId: 2, text: 'has run enterprise pricing' }],
    parts: [{ text: 'Enterprise pricing', state: 'unanswered' }],
    answer: null,
  })
  assert.deepEqual(checkExtraction(transcript, [raw]), { items: [raw], dropped: 0 })
})
