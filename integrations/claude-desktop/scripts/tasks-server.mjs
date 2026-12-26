// The plugin's MCP server: four tools that pass one request each to Job Applier.
import { randomUUID } from 'node:crypto'
import { createInterface } from 'node:readline'
import { call } from './job-applier.mjs'

const sessionId = randomUUID()
const text = (description) => ({ type: 'string', description })
const tool = (name, description, properties, { optional = {}, ...extra } = {}) => ({
  name,
  description,
  inputSchema: {
    type: 'object',
    properties: { ...properties, ...optional },
    required: Object.keys(properties),
    additionalProperties: false,
  },
  ...extra,
})
const taskId = text('The task ID.')
const claimToken = text('The token from claim_task.')

const tools = [
  tool('list_tasks', 'Lists waiting Job Applier tasks: IDs and kinds only.', {}),
  tool(
    'claim_task',
    'For a worker agent only. Claims one waiting task and returns its prompt, answer schema and claim token. A long prompt comes in numbered parts: call again with the claim token and the next part number.',
    { taskId },
    {
      optional: {
        claimToken: text('Only for a later part: the token from the first call.'),
        part: { type: 'integer', minimum: 2, description: 'Only for a later part: its number.' },
      },
      // Above the default size the result goes to a file, which a worker cannot open.
      _meta: { 'anthropic/maxResultSizeChars': 500_000 },
    },
  ),
  tool('submit_result', 'For a worker agent only. Submits the answer to a claimed task.', {
    taskId,
    claimToken,
    answer: text('Only the JSON answer, as text.'),
  }),
  tool('release_task', 'For a worker agent only. Gives up a claimed task.', {
    taskId,
    claimToken,
    reason: {
      type: 'string',
      enum: ['interrupted', 'needs_user', 'quota', 'signed_out', 'unavailable'],
      description: 'Why. After "interrupted" another worker tries the task.',
    },
  }),
]

// A finished answer should survive a restart of Job Applier, so an unreachable server gets
// about a minute. A refusal is final.
async function patiently(path, body) {
  for (let pause = 500; ; pause *= 2) {
    try {
      return await call(path, body)
    } catch (error) {
      if (error.cause === 'refused' || pause > 32_000) throw error
      await new Promise((resolve) => setTimeout(resolve, pause))
    }
  }
}

const run = {
  list_tasks: () => call('list', {}),
  async claim_task({ taskId, claimToken, part }) {
    if (claimToken || part) {
      const { next } = await patiently('part', { taskId, claimToken, part })
      if (!next) throw new Error('no part')
      return next
    }
    const { claim } = await patiently('claim', { taskId, sessionId })
    if (!claim) throw new Error('unclaimable')
    const { schema: answerSchema, ...rest } = claim
    return { ...rest, answerSchema }
  },
  submit_result: (input) => patiently('submit', input),
  release_task: (input) => patiently('release', input),
}

async function callTool({ name, arguments: input = {} }) {
  const reply = (value, isError = false) => ({ content: [{ type: 'text', text: value }], isError })
  if (!Object.hasOwn(run, name)) return reply('Unknown tool.', true)
  try {
    return reply(JSON.stringify(await run[name](input)))
  } catch (error) {
    if (error.message === 'unclaimable') return reply('This task is not waiting any more.', true)
    if (error.message === 'no part')
      return reply('That part is not available. Read parts in order while the claim lasts.', true)
    if (error.cause === 'refused') return reply('Job Applier refused the request.', true)
    return reply('Job Applier is not running or not set up on this Mac.', true)
  }
}

async function answer({ method, params }) {
  if (method === 'initialize')
    return {
      protocolVersion: params?.protocolVersion ?? '2025-06-18',
      capabilities: { tools: {} },
      serverInfo: { name: 'job-applier', version: '0.1.0' },
    }
  if (method === 'ping') return {}
  if (method === 'tools/list') return { tools }
  if (method === 'tools/call') return callTool(params ?? {})
  return undefined
}

const send = (message) =>
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n')

createInterface({ input: process.stdin })
  .on('line', async (line) => {
    let message
    try {
      message = JSON.parse(line)
    } catch {
      return send({ id: null, error: { code: -32700, message: 'Parse error' } })
    }
    // Job Applier shows that the plugin has connected.
    if (message.method === 'notifications/initialized') await call('list', {}).catch(() => {})
    if (message.id === undefined) return
    const result = await answer(message)
    send(
      result
        ? { id: message.id, result }
        : { id: message.id, error: { code: -32601, message: 'Method not found' } },
    )
  })
  .on('close', () => process.exit(0))
