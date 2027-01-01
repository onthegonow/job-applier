import { z } from 'zod'
import { Blocked } from './contract.js'
import { splitAnswer, type Remark } from './remarks.js'

type Parsed<T> = (
  | { ok: true; value: T }
  | {
      ok: false
      message: string
      /** The assistant says that it could not do it, in the shape of a stop. */
      stop?: boolean
    }
) & { remarks: Remark[] }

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

const depth = (issues: z.core.$ZodIssue[]) =>
  Math.max(0, ...issues.map((issue) => issue.path.length))
/**
 * A choice between shapes only says that none fits. What helps is why the nearest one does not:
 * the shape in which the answer got furthest, or each of them when that is not clear.
 */
function unfolded(issues: z.core.$ZodIssue[]): z.core.$ZodIssue[] {
  return issues.flatMap((issue) => {
    if (issue.code !== 'invalid_union' || !issue.errors.length) return issue
    const options = issue.errors.map(unfolded)
    const furthest = Math.max(...options.map(depth))
    return options
      .filter((each) => depth(each) === furthest)
      .flat()
      .map((each) => ({ ...each, path: [...issue.path, ...each.path] }))
  })
}

// Built from paths, codes and expected types only: an issue's own text can quote the answer.
function describe(issues: z.core.$ZodIssue[], schema: z.ZodType): string {
  const names = fieldNames(schema)
  const lines = unfolded(issues)
    .slice(0, 5)
    .map((issue) => {
      const path = issue.path
        .map((part) => (typeof part === 'number' || names.has(String(part)) ? String(part) : '*'))
        .join('.')
      const expected = issue.code === 'invalid_type' ? `, expected ${issue.expected}` : ''
      return `${path || '(root)'}: ${issue.code}${expected}`
    })
  return `The answer did not match the required shape. ${lines.join('; ')}`
}

/**
 * Reads a provider's answer as JSON, bare or in one code fence, and validates it without the
 * remarks it may carry. With `mayStop` a stop is no answer, also where the schema would let it pass.
 */
export function parseAnswer<T>(text: string, schema: z.ZodType<T>, mayStop = false): Parsed<T> {
  const trimmed = text.trim()
  let data: unknown
  try {
    data = JSON.parse(fence.exec(trimmed)?.[1] ?? trimmed)
  } catch {
    return { ok: false, message: 'The answer was not valid JSON.', remarks: [] }
  }
  const { answer, remarks } = splitAnswer(data)
  if (mayStop && Blocked.safeParse(answer).success)
    return { ok: false, message: 'The assistant could not do this.', stop: true, remarks }
  // A schema can throw, from its own transform or because it is async, and the thrown
  // text can quote the answer. It is dropped.
  try {
    const result = schema.safeParse(answer)
    return result.success
      ? { ok: true, value: result.data, remarks }
      : { ok: false, message: describe(result.error.issues, schema), remarks }
  } catch {
    return { ok: false, message: 'The answer could not be checked.', remarks }
  }
}
