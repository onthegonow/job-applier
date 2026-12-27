// Holds this plugin's agents to the few tools their work needs, because they read pages and
// messages written by strangers. It only ever denies: permission prompts stay the person's.
// Any failure exits 1, which guard.sh turns into a block.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { guardFile, inChat, localFile } from './job-applier.mjs'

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
if (typeof agent !== 'string' || typeof tool !== 'string') throw new Error('Unreadable call')
// Another agent whose call only mentions one of ours.
if (agent.startsWith('job-applier:')) inChat([session], check)

function check() {
  if (!Object.hasOwn(allowed, agent) || !allowed[agent](tool)) {
    const hookSpecificOutput = {
      hookEventName: 'PreToolUse',
      permissionDecision: 'deny',
      permissionDecisionReason: 'Job Applier’s workers may not use this tool.',
    }
    console.log(JSON.stringify({ hookSpecificOutput }))
  } else if (tool === answering[0] && typeof given?.taskId === 'string' && !given.claimToken) {
    // Proof for claim_task that this guard runs for this agent.
    mkdirSync(localFile('assistant'), { recursive: true, mode: 0o700 })
    writeFileSync(guardFile(given.taskId), agent, { mode: 0o600 })
  }
}
