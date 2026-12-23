// Some forms have a separate résumé autofill tool before the actual attachment.
export function documentStep(
  field: { kind: string; acceptsLetter: boolean },
  prompt: string,
  letterAllowed: boolean,
) {
  if (field.acceptsLetter) return letterAllowed ? 'letter' : undefined
  if (field.kind !== 'file' || /\bauto[\s-]*fill\b/i.test(prompt)) return
  if (/\b(?:r[eé]sum[eé]|cv|curriculum vitae|lebenslauf)(?!\p{L})/iu.test(prompt)) return 'resume'
}
