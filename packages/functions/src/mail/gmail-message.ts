// One message as the Gmail connector gives it: headers, and text in nested parts.
import { load } from 'cheerio'
import { z } from 'zod'

const Part = z.object({
  mime_type: z.string().nullish(),
  filename: z.string().nullish(),
  headers: z.array(z.object({ name: z.string(), value: z.string().nullish() })).nullish(),
  body: z
    .object({
      size: z.number().nullish(),
      content: z.string().nullish(),
      base64_url_content: z.base64url().or(z.base64()).or(z.literal('')).nullish(),
      attachment_id: z.string().nullish(),
    })
    .nullish(),
  get parts() {
    return z.array(Part).nullish()
  },
})
type Part = z.infer<typeof Part>
export const GmailMessage = z.object({
  id: z.string(),
  thread_id: z.string(),
  // Milliseconds since 1970, as in Gmail's own API. Seconds or a date would be another form.
  internal_date: z.string().regex(/^\d{12,13}$/),
  payload: Part,
})
export type GmailMessage = z.infer<typeof GmailMessage>

/** The values of one header, whose name can be in any case. */
export const header = ({ headers }: Part, name: string) =>
  (headers ?? []).filter((h) => h.name.toLowerCase() === name).map(({ value }) => value ?? '')

const blocks = 'address,article,blockquote,dd,div,dl,dt,footer,h1,h2,h3,h4,h5,h6,header,hr,li,p,pre'
/** The words of an HTML message, with a line for each block. */
function readable(html: string) {
  const $ = load(html)
  $('head,script,style,template,title').remove()
  $('br').replaceWith('\n')
  $(blocks + ',section,table,tr,ul,ol').append('\n')
  $('td,th').append(' ')
  return $.root()
    .text()
    .replace(/[^\S\n]+/g, ' ')
    .replace(/ ?\n ?/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

function decoded(part: Part) {
  const { content, base64_url_content: encoded } = part.body ?? {}
  if (content || !encoded) return content ?? ''
  const charset = /charset="?([\w.:-]+)/i.exec(header(part, 'content-type')[0] ?? '')?.[1]
  const bytes = Buffer.from(encoded, 'base64url')
  try {
    return new TextDecoder(charset).decode(bytes)
  } catch {
    return bytes.toString('utf8') // A character set that nobody knows.
  }
}

/** Null when there is text that the connector left out. A message without any text gives ''. */
export function textOf(part: Part): string | null {
  const disposition = header(part, 'content-disposition')[0] ?? ''
  if (part.filename || /^\s*attachment/i.test(disposition)) return ''
  const type = part.mime_type?.toLowerCase() ?? 'text/plain'
  if (part.parts?.length) {
    const found = part.parts.map((each) => ({
      plain: each.mime_type?.toLowerCase() === 'text/plain',
      each,
    }))
    // The same text in several forms: the plain one, or else the last that has any.
    if (type === 'multipart/alternative') {
      const texts = found.map(({ plain, each }) => ({ plain, text: textOf(each) }))
      const written = texts.filter(({ text }) => text?.trim())
      const best = written.find(({ plain }) => plain) ?? written.at(-1)
      return best?.text ?? (texts.some(({ text }) => text === null) ? null : '')
    }
    const texts = part.parts.map(textOf)
    return texts.includes(null) ? null : texts.filter((text) => text?.trim()).join('\n\n')
  }
  if (type !== 'text/plain' && type !== 'text/html') return ''
  const text = decoded(part)
  if (!text && (part.body?.attachment_id || part.body?.size)) return null
  return type === 'text/html' ? readable(text) : text
}

/** Names and types only, so that a form nobody knows can be logged without anybody's mail. */
export function structureOf(value: unknown, depth = 0): unknown {
  if (value === null || typeof value !== 'object') return value === null ? 'null' : typeof value
  if (depth > 8) return '…'
  if (Array.isArray(value)) {
    const kinds = value.slice(0, 10).map((each) => JSON.stringify(structureOf(each, depth + 1)))
    return [...new Set(kinds)].map((each) => JSON.parse(each) as unknown)
  }
  return Object.fromEntries(
    Object.entries(value)
      .slice(0, 40)
      // A name that is no plain word can be content, such as an address.
      .map(([name, each]) => [
        /^[a-z][a-z_]{0,30}$/i.test(name) ? name : '…',
        structureOf(each, depth + 1),
      ]),
  )
}
/** Gmail answered, but in a form this app does not know. `structure` holds nothing anybody wrote. */
export class UnknownForm extends Error {
  readonly structure: string
  constructor(tool: string, value: unknown) {
    super('format')
    this.structure = tool + ' ' + JSON.stringify(structureOf(value)).slice(0, 4000)
  }
}
