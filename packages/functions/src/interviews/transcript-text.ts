import { createHash } from 'node:crypto'
import type { z } from 'zod'
import { BadRequestError } from '#pikku/error'
import type { Segment, Transcript } from './interview.schemas.js'

type Turn = Omit<z.infer<typeof Segment>, 'id'>

const TIME = String.raw`(?:\d{1,2}:)?\d{1,2}:\d{2}(?:[.,]\d{1,3})?`
// "[00:01:02] ", "00:01:02 " or "0:03 - " at the start of a line.
const leadingTime = new RegExp(
  String.raw`^(?:[\[(](${TIME})[\])]|(\d{1,2}:\d{2}:\d{2}(?:[.,]\d{1,3})?)(?=\s|$)|(${TIME})(?=\s+[-–—]\s))\s*(?:[-–—]\s+)?(.*)$`,
)
// "Name  00:01:02" or "Name (1:02)", alone on a line or before a colon.
const trailingTime = new RegExp(
  String.raw`^(.+?)(?:\s*[\[(](${TIME})[\])]|\s+(\d{1,2}:\d{2}:\d{2})|\s{2,}(${TIME}))$`,
)
const labelled = /^([^:]{1,80}?)\s*:(?:\s+(.*))?$/
const nameLike =
  /^\p{Lu}[\p{L}\p{M}'’.-]*(?: (?:\p{Lu}[\p{L}\p{M}'’.-]*|\d{1,2}|\([^()]{1,30}\)|de|del|van|von|der|da|di|le|la|bin|al)){0,4}$/u
const generic =
  /^(?:interviewer|interviewee|candidate|recruiter|host|guest|me|them|you|(?:unknown )?speaker(?: ?\d+)?|participant(?: ?\d+)?)$/i
const cueTiming = new RegExp(String.raw`^\s*((?:\d+:)?\d{1,2}:\d{2}[.,]\d{1,3})\s*-->`)
const MAX_SEGMENTS = 5000

const seconds = (time: string) =>
  Math.floor(
    time
      .replace(',', '.')
      .split(':')
      .reduce((total, part) => total * 60 + Number(part), 0),
  )

type Line = {
  raw: string
  at: number | null
  /** A possible speaker, which only the rest of the file can confirm. */
  name?: string
  text: string
  alone: boolean
  colon: boolean
  /** The time follows the name, as in "Alex Example  00:01:02". */
  signed: boolean
}

function readLine(raw: string): Line {
  let rest = raw.trim()
  let at: number | null = null
  const lead = leadingTime.exec(rest)
  if (lead) {
    at = seconds(lead[1] ?? lead[2] ?? lead[3])
    rest = lead[4].trim()
  }
  const label = labelled.exec(rest)
  let name = (label ? label[1] : rest).trim()
  const trail = trailingTime.exec(name)
  if (trail) name = trail[1].trim()
  if (name.length <= 60 && nameLike.test(name)) {
    if (trail) at = seconds(trail[2] ?? trail[3] ?? trail[4])
    const text = label ? (label[2] ?? '').trim() : ''
    return { raw, at, name, text, alone: !text, colon: !!label, signed: !!trail }
  }
  return { raw, at, text: rest, alone: false, colon: false, signed: false }
}

/** Keeps a label as a speaker only when the file shows it is one. */
function speakers(lines: Line[]) {
  const seen = new Map<string, number>()
  for (const line of lines) if (line.name) seen.set(line.name, (seen.get(line.name) ?? 0) + 1)
  const dialogue = lines.every((line) => line.name && !line.alone)
  return (line: Line) => {
    const { name } = line
    if (!name) return false
    if (generic.test(name)) return true
    const repeated = seen.get(name)! > 1
    if (line.colon) return repeated || line.at !== null || dialogue
    // A bare line is weak evidence: "Alex Example  00:01:02" names someone, "Yes" does not.
    return line.signed || (repeated && (line.at !== null || name.includes(' ')))
  }
}

function plainTurns(text: string): Turn[] {
  const lines = text.split('\n').map((raw) => (raw.trim() ? readLine(raw) : null))
  const isSpeaker = speakers(lines.filter((line) => line !== null))
  const turns: (Turn & { raw: string })[] = []
  let gap = false
  for (const line of lines) {
    if (!line) {
      gap = true
      continue
    }
    const current = turns.at(-1)
    if (isSpeaker(line))
      turns.push({ speaker: line.name!, at: line.at, text: line.text, raw: line.raw.trim() })
    else {
      // Not a speaker after all, so the whole line is what was said.
      const said = line.name ? line.raw.trim().replace(leadingTime, '$4') : line.text
      if (current && line.at === null && (!current.text || (current.speaker && !gap)))
        current.text = current.text ? current.text + ' ' + said : said
      else turns.push({ speaker: null, at: line.at, text: said, raw: line.raw.trim() })
    }
    gap = false
  }
  // A label with nothing after it stays as text, so that no line disappears.
  return turns.map(({ raw, ...turn }) =>
    turn.text ? turn : { speaker: null, at: turn.at, text: raw },
  )
}

const unmarked = (text: string) =>
  text
    .replace(/<\/?(?:v|c|i|b|u|ruby|rt|lang|font)\b[^>]*>|<\d[\d:.]*>/g, '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .trim()

/** WebVTT and SRT. */
function cueTurns(text: string): Turn[] {
  const cues: { at: number | null; lines: string[] }[] = []
  const say = (line: string) => {
    if (!cues.length) cues.push({ at: null, lines: [] })
    cues.at(-1)!.lines.push(line)
  }
  const vtt = text.startsWith('WEBVTT')
  for (const block of text.split(/\n[ \t]*\n/)) {
    const lines = block.split('\n').filter((line) => line.trim())
    const first = lines.findIndex((line) => cueTiming.test(line))
    if (first < 0) {
      if (!vtt || !/^(?:WEBVTT|NOTE|STYLE|REGION)\b/.test(lines[0] ?? '')) lines.forEach(say)
      continue
    }
    lines.forEach((line, i) => {
      const timing = cueTiming.exec(line)
      if (timing) return cues.push({ at: seconds(timing[1]), lines: [] })
      // The line above a timing is its identifier. SRT numbers them, WebVTT names them.
      const identifier =
        cueTiming.test(lines[i + 1] ?? '') &&
        (/^\s*\d+\s*$/.test(line) || (vtt && i === 0 && first === 1))
      if (!identifier && !(i < first && /^WEBVTT\b/.test(line))) say(line)
    })
  }
  const turns: Turn[] = []
  for (const cue of cues) {
    let speaker: string | null = null
    let said: string[] = []
    const end = () => {
      const text = said.join(' ')
      said = []
      if (!text) return
      const previous = turns.at(-1)
      // Subtitles break sentences across cues, and a quote has to fit inside one segment.
      if (previous && previous.speaker === speaker && previous.text.length + text.length < 1000)
        previous.text += ' ' + text
      else turns.push({ speaker, at: cue.at, text })
    }
    for (const line of cue.lines) {
      const voice = /^\s*<v(?:\.[^\s>]*)?\s+([^>]+)>/.exec(line)
      let words = unmarked(line)
      const label = voice ? null : labelled.exec(words)
      const name = voice?.[1].trim() ?? (label && nameLike.test(label[1]) ? label[1] : undefined)
      if (name) {
        end()
        speaker = name
        if (label) words = label[2] ?? ''
      }
      if (words) said.push(words)
    }
    end()
  }
  return turns
}

/** Joins neighbours until the transcript fits, writing labels into the text if speakers differ. */
function fit(turns: Turn[]): Turn[] {
  if (turns.length <= MAX_SEGMENTS) return turns
  const size = Math.ceil(turns.length / MAX_SEGMENTS)
  return Array.from({ length: Math.ceil(turns.length / size) }, (_, i) => {
    const group = turns.slice(i * size, (i + 1) * size)
    const same = group.every((turn) => turn.speaker === group[0].speaker)
    return {
      speaker: same ? group[0].speaker : null,
      at: group[0].at,
      text: group
        .map((turn) => (same || !turn.speaker ? turn.text : `${turn.speaker}: ${turn.text}`))
        .join(' '),
    }
  })
}

export function parseTranscriptText(name: string, text: string): z.infer<typeof Transcript> {
  const source = text
    .replace(/^\uFEFF/, '')
    .replace(/\r\n?/g, '\n')
    .trim()
  const cued = /^WEBVTT\b/.test(source) || source.split('\n').some((line) => cueTiming.test(line))
  const segments = fit(cued ? cueTurns(source) : plainTurns(source)).map((turn, id) => ({
    id,
    ...turn,
  }))
  if (!segments.length) throw new BadRequestError('The transcript has no text.')
  return {
    source: 'file',
    externalId: createHash('sha256').update(source).digest('hex'),
    revision: '1',
    title: name.replace(/\.(?:txt|md|vtt|srt)$/i, '').trim() || 'Interview',
    startedAt: null,
    endedAt: null,
    attendees: [...new Set(segments.flatMap((s) => (s.speaker ? [s.speaker] : [])))],
    calendarEventId: null,
    meetingLink: null,
    segments,
  }
}
