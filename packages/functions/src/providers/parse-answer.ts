import { z } from 'zod'

type Parsed<T> = { ok: true; value: T } | { ok: false; message: string }

const fence = /^```(?:json)?[ \t]*\r?\n([\s\S]*?)\r?\n```$/i

/** Field names the schema declares. Any other path segment was chosen by the answer. */
function fieldNames(schema: z.ZodType): Set<string> {
  const names = new Set<string>()
  const visit = (node: unknown) => {
    if (typeof node !== 'object' || node === null) return
    if ('properties' in node) {
      for (const name of Object.keys(node.properties as object)) names.add(name)
    }
    Object.values(node).forEach(visit)
  }
  visit(z.toJSONSchema(schema, { io: 'input', unrepresentable: 'any' }))
  return names
}

// Built from paths, codes and expected types only: an issue's own text can quote the answer.
function describe(issues: z.core.$ZodIssue[], schema: z.ZodType): string {
  const names = fieldNames(schema)
  const lines = issues.slice(0, 5).map((issue) => {
    const path = issue.path
      .map((part) => (typeof part === 'number' || names.has(String(part)) ? String(part) : '*'))
      .join('.')
    const expected = issue.code === 'invalid_type' ? `, expected ${issue.expected}` : ''
    return `${path || '(root)'}: ${issue.code}${expected}`
  })
  return `The answer did not match the required shape. ${lines.join('; ')}`
}

/** Reads a provider's answer as JSON, bare or in one code fence, and validates it. */
export function parseAnswer<T>(text: string, schema: z.ZodType<T>): Parsed<T> {
  const trimmed = text.trim()
  let data: unknown
  try {
    data = JSON.parse(fence.exec(trimmed)?.[1] ?? trimmed)
  } catch {
    return { ok: false, message: 'The answer was not valid JSON.' }
  }
  // A schema can throw, from its own transform or because it is async, and the thrown
  // text can quote the answer. It is dropped.
  try {
    const result = schema.safeParse(data)
    return result.success
      ? { ok: true, value: result.data }
      : { ok: false, message: describe(result.error.issues, schema) }
  } catch {
    return { ok: false, message: 'The answer could not be checked.' }
  }
}
