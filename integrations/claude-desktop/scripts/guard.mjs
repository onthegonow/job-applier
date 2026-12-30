// Holds this plugin's agents to the few tools their work needs, because they read pages and
// messages written by strangers. Any failure there exits 1, which guard.sh turns into a block.
// For this plugin's own tools it also asks the app whether the call needs a question. Without a
// clear answer it says nothing, and Claude decides as usual.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { guardFile, inChat, localFile, questionFor } from './job-applier.mjs'

const own = (...names) => names.map((name) => 'mcp__plugin_job-applier_tasks__' + name)
const answering = own('claim_task', 'submit_result', 'release_task')
const chrome = [
  'tabs_context_mcp',
  'tabs_create_mcp',
  'tabs_close_mcp',
  'navigate',
  'computer',
  'read_page',
  'get_page_text',
  'find',
  'form_input',
  'file_upload',
  'javascript_tool',
].map((name) => 'mcp__claude-in-chrome__' + name)

/** The app's own browser does the work, so a worker has no use for the person's. */
const ownBrowser = () =>
  JSON.parse(readFileSync(localFile('assistant-access.json'), 'utf8')).ownBrowser === true

const allowed = {
  'job-applier:worker': (tool) => answering.includes(tool),
  'job-applier:browser-worker': (tool) =>
    [...answering, ...own('task_step'), 'ToolSearch'].includes(tool) ||
    (chrome.includes(tool) && !ownBrowser()),
  // The connector's server name is different for every account, so only the end is known.
  'job-applier:mail-reader': (tool) =>
    [...answering, 'ToolSearch'].includes(tool) ||
    /^mcp__(?!plugin_)[\w-]+?__(search_threads|get_thread|get_message)$/.test(tool),
  // Reads the schedule and messages. It can change neither.
  'job-applier:scheduler': (tool) =>
    [...answering, 'ToolSearch'].includes(tool) ||
    /^mcp__(?!plugin_)[\w-]+?__(search_threads|get_thread|get_message|list_calendars|list_events|get_event|suggest_time)$/.test(
      tool,
    ),
  // Sends one reply in a thread that exists. It cannot start a thread, forward or draft.
  'job-applier:mail-sender': (tool) =>
    [...answering, 'ToolSearch'].includes(tool) ||
    /^mcp__(?!plugin_)[\w-]+?__(get_thread|reply)$/.test(tool),
}

const {
  agent_type: agent,
  tool_name: tool,
  tool_input: given,
  session_id: session,
} = JSON.parse(readFileSync(0, 'utf8'))
if (typeof tool !== 'string') throw new Error('Unreadable call')
// Any other caller is held to nothing here.
const guarded = typeof agent === 'string' && agent.startsWith('job-applier:')
const decide = (permissionDecision, permissionDecisionReason) =>
  console.log(
    JSON.stringify({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision,
        permissionDecisionReason,
      },
    }),
  )

/** What the app says about a call of this plugin's own tools: `allow`, `ask`, or nothing. */
async function answerFor() {
  const decision = await questionFor(tool, given).catch(() => null)
  if (decision === 'allow') decide('allow', 'The person chose this in Job Applier.')
  // Also when Claude's own settings allow every tool of the plugin.
  if (decision === 'ask') decide('ask', 'Job Applier asks before it sends, fills in or approves.')
}

/** Says whether the agent may use the tool, and denies it if not. */
function check() {
  if (!Object.hasOwn(allowed, agent) || !allowed[agent](tool)) {
    decide('deny', 'Job Applier’s workers may not use this tool.')
    return false
  }
  if (tool === answering[0] && typeof given?.taskId === 'string' && !given.claimToken) {
    // Proof for claim_task that this guard runs for this agent.
    mkdirSync(localFile('assistant'), { recursive: true, mode: 0o700 })
    writeFileSync(guardFile(given.taskId), agent, { mode: 0o600 })
  }
  return true
}

inChat([session], () => {
  if (guarded && !check()) return
  if (tool.startsWith(own('')[0])) return answerFor()
})
