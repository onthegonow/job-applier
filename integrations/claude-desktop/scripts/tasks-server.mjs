// The MCP server of both assistants. A chat keeps this process for as long as it is open, so it only
// speaks the protocol. The tools come from `live.mjs`, which follows the app across updates.
// With --main-thread there are no worker tools: see `tasks.mjs`.
import { createInterface } from 'node:readline'
import { current } from './live.mjs'
import { chatsOf } from './tasks.mjs'

const send = (message) =>
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n')

/** The tools as the assistant last read them, and the newer ones it was told to read. */
let offered = null
let newer = null

const refusal = (text) => ({ content: [{ type: 'text', text }], isError: true })
const inputOf = (tools, name) =>
  JSON.stringify(tools.find((tool) => tool.name === name)?.inputSchema)

/** The code for these chats now. Tells the assistant when that has other tools than it knows. */
async function codeFor(chats) {
  const found = await current(chats)
  const { tools } = found.code
  const known = newer ?? offered
  if (known && JSON.stringify(known) !== JSON.stringify(tools)) {
    newer = tools
    send({ method: 'notifications/tools/list_changed' })
  }
  return found
}

async function callTool(params) {
  const chats = chatsOf(params._meta)
  let { code, problem } = await codeFor(chats)
  let result
  for (;;) {
    const known = offered && inputOf(offered, params.name)
    if (known && known !== inputOf(code.tools, params.name))
      return refusal(
        'An update of Job Applier changed this tool, so nothing was done. Look at the tool again and call it as it is now. If it looks the same as before, this chat cannot see the change: tell the person to start a new chat.',
      )
    result = await code.callTool(params)
    if (!result._meta?.[code.refusedVersion]) break
    // The app was updated during the call and did nothing. Its new code may ask once more.
    const next = await codeFor(chats)
    problem = next.problem
    if (next.code === code) break
    code = next.code
  }
  if (result.isError && problem) result.content.push({ type: 'text', text: problem })
  return result
}

async function answer({ method, params }) {
  if (method === 'initialize') {
    const { code } = await codeFor([process.env.CLAUDE_CODE_SESSION_ID])
    return {
      protocolVersion: params?.protocolVersion ?? '2025-06-18',
      capabilities: { tools: { listChanged: true } },
      serverInfo: { name: 'job-applier', version: code.version },
    }
  }
  if (method === 'ping') return {}
  if (method === 'tools/list') {
    offered = newer ?? (await current([process.env.CLAUDE_CODE_SESSION_ID])).code.tools
    newer = null
    return { tools: offered }
  }
  if (method === 'tools/call') return callTool(params ?? {})
  return undefined
}

const receive = async (line) => {
  let message
  try {
    message = JSON.parse(line)
  } catch {
    return send({ id: null, error: { code: -32700, message: 'Parse error' } })
  }
  if (message.id === undefined) return
  const result = await answer(message)
  send(
    result
      ? { id: message.id, result }
      : { id: message.id, error: { code: -32601, message: 'Method not found' } },
  )
}

createInterface({ input: process.stdin })
  .on('line', (line) => void receive(line))
  .on('close', () => process.exit(0))
