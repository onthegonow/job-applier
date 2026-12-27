import { load } from 'cheerio'
import { strFromU8, unzipSync } from 'fflate'
import { macPdfText } from './mac-pdf.js'

/** The words in a file, and the addresses behind its linked words. Nothing is interpreted. */
export type FileText = { text: string; links: string[] }

const maxPart = 20 * 1024 * 1024

function wordText(bytes: Uint8Array): FileText {
  const parts = unzipSync(bytes, {
    filter: ({ name, originalSize }) =>
      /^word\/(?:(?:document|header\d*|footer\d*)\.xml|_rels\/[^/]+\.rels)$/.test(name) &&
      originalSize <= maxPart,
  })
  const xml = (name: string) => load(strFromU8(parts[name]), { xml: true })
  const names = Object.keys(parts)
  const order = (name: string) => (name.includes('header') ? 0 : name.includes('footer') ? 2 : 1)
  const text = names
    .filter((name) => !name.endsWith('.rels'))
    .sort((a, b) => order(a) - order(b))
    .map((name) => {
      const $ = xml(name)
      // The same text again, for older versions of Word.
      $('mc\\:Fallback').remove()
      return $('w\\:p, w\\:r > w\\:t, w\\:r > w\\:tab, w\\:r > w\\:br')
        .toArray()
        .map((node) => (node.name === 'w:t' ? $(node).text() : node.name === 'w:tab' ? '\t' : '\n'))
        .join('')
    })
    .join('\n')
  const links = names
    .filter((name) => name.endsWith('.rels'))
    .flatMap((name) => {
      const $ = xml(name)
      return $('Relationship[TargetMode="External"]')
        .toArray()
        .map((node) => $(node).attr('Target') ?? '')
    })
  return { text, links }
}

/** Gives no text for a file that is damaged or has none, such as a scan. */
export async function resumeText(name: string, bytes: Buffer): Promise<FileText> {
  const type = name.slice(name.lastIndexOf('.')).toLowerCase()
  if (type === '.pdf') return macPdfText(bytes)
  if (type !== '.docx') return { text: bytes.toString('utf8'), links: [] }
  try {
    return wordText(bytes)
  } catch {
    return { text: '', links: [] }
  }
}
