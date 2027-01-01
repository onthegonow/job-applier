// Finding what an assistant quoted in the text it was given. A quote counts only as it stands there.

export const plain = (text: string) => text.replace(/\s+/gu, ' ').trim()

// One character for one, so a position in the result is the same position in the text.
const sameSigns = (text: string) =>
  text
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/[\u2010-\u2015]/g, '-')

/** The passage as the text has it, also when it was copied with plain quotes or dashes. */
export function passageIn(text: string, quote: string) {
  const [whole, wanted] = [plain(text), plain(quote)]
  const at = wanted ? sameSigns(whole).indexOf(sameSigns(wanted)) : -1
  return at < 0 ? undefined : whole.slice(at, at + wanted.length)
}

const quoted = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
/** A name as it stands in a text, as whole words, or nothing. */
export function standsIn(text: string, name: string) {
  const words = plain(name)
  if (!words) return
  const at = `(?<![\\p{L}\\p{N}])${quoted(words)}(?![\\p{L}\\p{N}])`
  return new RegExp(at, 'iu').exec(plain(text))?.[0]
}
