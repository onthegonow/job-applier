/**
 * A workflow step as its author named it. Pikku stores a gate with a prefix, and each look of a wait
 * with its number, such as `Wait for the draft #2 wait`.
 */
export const stepTitle = (name: string) =>
  name.replace(/^__workflow_approval:/, '').replace(/ #\d+(?: wait)?$/, '')

/** What a document generation is doing at this step, in a sentence. */
export function generationSentence(name: string) {
  const title = stepTitle(name)
  if (/usage limit/i.test(title))
    return 'The assistant reached its usage limit. This goes on by itself once that ends.'
  if (/coverage/i.test(title))
    return 'The assistant is checking how far the résumé covers the requirements.'
  if (/requirements/i.test(title)) return 'The assistant is reading the requirements of the job.'
  if (/editor/i.test(title)) return 'The assistant is putting the letter in the editor.'
  if (/review/i.test(title)) return 'The assistant is reviewing the draft.'
  if (/draft|generat/i.test(title)) return 'The assistant is writing the draft.'
  return 'The assistant is getting ready.'
}
