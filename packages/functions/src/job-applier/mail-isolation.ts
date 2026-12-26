/**
 * Thread options for the turn that reads untrusted mail. The host must confirm
 * `isolatedDynamicTools`, or no turn may start: without it the person's own MCP
 * servers are inherited, and an empty `mcp_servers` table does not remove them.
 */
export function isolatedThread(cwd: string, instructions: string) {
  return {
    cwd,
    sandbox: 'read-only',
    approvalPolicy: 'never',
    baseInstructions: instructions,
    developerInstructions: instructions,
    config: {
      'features.apps': false,
      mcp_servers: {},
      'features.shell_tool': false,
      'features.multi_agent': false,
      web_search: 'disabled',
    },
    ephemeral: true,
    dynamicTools: [],
    environments: [],
    isolatedDynamicTools: true,
  }
}

// Anything else an item can be is a tool, or unknown and treated as one.
const conversation = ['userMessage', 'agentMessage', 'reasoning', 'plan', 'contextCompaction']

export function reportsToolUse(message: {
  method?: string
  params?: { item?: { type?: string } }
}) {
  if (message.method !== 'item/started' && message.method !== 'item/completed') return false
  return !conversation.includes(message.params?.item?.type ?? '')
}
