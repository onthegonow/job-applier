// Programs that stand in for the assistants' own, as code to write to a file. The unit tests and the
// flows share them. Each keeps what it is told, and its log, beside its own file. The last one is
// no stand-in: it runs the plugin's own waiter.
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'

// Speaks the app-server protocol from plan.json beside it, and logs each start and prompt.
export const chatGptProgram = String.raw`
const fs = require('node:fs')
const path = require('node:path')
const here = (name) => path.join(__dirname, name)
fs.appendFileSync(here('started.log'), process.argv.slice(1).join(' ') + '\n')
const plan = JSON.parse(fs.readFileSync(here('plan.json'), 'utf8'))
if (plan.exit) process.exit(1)
// Putting a finished thread away takes no conversation.
if (process.argv[2] === 'archive') process.exit(0)
const thread = { id: '00000000-0000-4000-8000-0000000000aa' }
const queued = () => fs.existsSync(here('queue.json')) ? JSON.parse(fs.readFileSync(here('queue.json'), 'utf8')) : []
const emit = (message) => console.log(JSON.stringify(message))
require('node:readline').createInterface({ input: process.stdin }).on('close', () => process.exit(0)).on('line', (line) => {
  const { id, method, params } = JSON.parse(line)
  if (id === undefined) return
  if (method === 'initialize') return emit({ id, result: { userAgent: 'codex/1.2.3' } })
  if (method === 'account/read') return emit({ id, result: { account: plan.account === undefined ? { type: 'chatgpt' } : plan.account, requiresOpenaiAuth: true } })
  if (method === 'account/rateLimits/read') return emit({ id, result: { rateLimits: { primary: { usedPercent: 100, resetsAt: plan.resetsAt } } } })
  if (method === 'thread/queue/list') return emit({ id, result: { data: queued() } })
  if (method === 'thread/queue/add') {
    if (plan.noQueue) return emit({ id, error: { message: 'unknown method' } })
    fs.writeFileSync(here('next-queue.json'), JSON.stringify([...queued(), params]))
    fs.renameSync(here('next-queue.json'), here('queue.json'))
    return emit({ id, result: {} })
  }
  // Installs as the real one does: a copy in its cache, and one entry each in its settings.
  if (/^(plugin|marketplace)\//.test(method)) {
    fs.appendFileSync(here('installs.log'), method + '\n')
    const home = process.env.CODEX_HOME
    const file = path.join(home, 'config.toml')
    const copy = path.join(home, 'plugins/cache/job-applier/job-applier')
    const table = method.startsWith('plugin') ? '\n[plugins."job-applier@job-applier"]\n' : '\n[marketplaces.job-applier]\n'
    const settings = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : ''
    const at = settings.indexOf(table)
    if (/(add|install)$/.test(method) ? method === 'marketplace/add' && at >= 0 && !settings.includes(params.source) : at < 0)
      return emit({ id, error: { message: 'refused' } })
    const next = at < 0 ? -1 : settings.indexOf('\n[', at + 2)
    const rest = at < 0 ? settings : settings.slice(0, at) + (next < 0 ? '' : settings.slice(next))
    fs.rmSync(method.startsWith('plugin') ? copy : here('none'), { recursive: true, force: true })
    if (method === 'plugin/install') {
      const root = path.join(path.dirname(params.marketplacePath), '../..')
      const [plugin] = JSON.parse(fs.readFileSync(params.marketplacePath, 'utf8')).plugins
      const from = path.join(root, plugin.source.path)
      const { version } = JSON.parse(fs.readFileSync(path.join(from, 'plugin.json'), 'utf8'))
      fs.cpSync(from, path.join(copy, version), { recursive: true })
    }
    fs.writeFileSync(file, rest + (method === 'plugin/install' ? table + 'enabled = true\n'
      : method === 'marketplace/add' ? table + 'source_type = "local"\nsource = ' + JSON.stringify(params.source) + '\n' : ''))
  }
  emit({ id, result: { thread, turn: { id: 'turn' }, isolatedDynamicTools: true, data: [] } })
  if (method !== 'turn/start') return
  fs.appendFileSync(here('prompts.log'), JSON.stringify(params.input[0].text) + '\n')
  if (plan.hang) return
  const answers = Array.isArray(plan.answer) ? plan.answer : [plan.answer ?? { sum: 42 }]
  const turns = fs.readFileSync(here('prompts.log'), 'utf8').trim().split('\n').length
  const text = JSON.stringify(answers[Math.min(turns, answers.length) - 1])
  if (!plan.error) emit({ method: 'item/completed', params: { threadId: thread.id, turnId: 'turn', item: { type: 'agentMessage', text } } })
  emit({ method: 'turn/completed', params: { threadId: thread.id, turn: { id: 'turn', status: plan.error ? 'failed' : 'completed', error: plan.error } } })
})
`
// Changes the settings as the real one was seen to do, and logs each call.
export const claudeProgram = String.raw`
const fs = require('node:fs')
const path = require('node:path')
const [, , ...args] = process.argv
if (args.shift() !== 'plugin') process.exit(1)
fs.appendFileSync(path.join(__dirname, 'installs.log'), args.join(' ') + '\n')
const file = path.join(process.env.CLAUDE_CONFIG_DIR, 'settings.json')
const all = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {}
const plugins = (all.enabledPlugins ??= {})
const markets = (all.extraKnownMarketplaces ??= {})
const [what, name, source] = args
if (what === 'uninstall' && name in plugins) delete plugins[name]
else if (what === 'install' && markets[name.split('@')[1]]) plugins[name] = true
else if (what === 'marketplace' && name === 'add') {
  const { name } = JSON.parse(fs.readFileSync(path.join(source, '.claude-plugin/marketplace.json'), 'utf8'))
  if (markets[name] && markets[name].source.path !== source) process.exit(1)
  markets[name] = { source: { source: 'directory', path: source } }
} else if (what === 'marketplace' && name === 'remove' && markets[source]) {
  delete markets[source]
  for (const key of Object.keys(plugins)) if (key.endsWith('@' + source)) delete plugins[key]
} else process.exit(1)
fs.mkdirSync(path.dirname(file), { recursive: true })
fs.writeFileSync(file, JSON.stringify(all, null, 2))
`

const waiter = fileURLToPath(
  new URL('../../../../../integrations/claude-desktop/scripts/wait-for-work.mjs', import.meta.url),
)
/**
 * Starts the waiter of Claude's plugin beside this chat, as the plugin's hook does when a turn
 * ends. `done` has its exit code and what it says to the chat. It ends itself with this process, and is ended after 30 seconds.
 */
export function pluginWaiter({ home, root }: { home: string; root: string }, thread: string) {
  const child = spawn(process.execPath, ['--no-install', '--no-env-file', waiter], {
    env: { HOME: home, JOB_APPLIER_ROOT: root },
    stdio: ['pipe', 'ignore', 'pipe'],
    timeout: 30_000,
  })
  let said = ''
  child.stderr.on('data', (chunk) => (said += chunk))
  child.stdin.end(JSON.stringify({ hook_event_name: 'Stop', session_id: thread }))
  const done = new Promise<{ code: number | null; said: string }>((resolve, reject) =>
    child.on('error', reject).on('close', (code) => resolve({ code, said })),
  )
  return { done, running: () => child.exitCode === null, stop: () => void child.kill() }
}
