const plugin = 'plugins/job-applier/'
const source = 'integrations/chatgpt-desktop/'
const server = 'integrations/claude-desktop/scripts/'

/**
 * The plugin for the ChatGPT app, as a folder it can install from: where each file goes, and where
 * it comes from in the repository. Every packaged copy of the app carries exactly these. The tools
 * server is the one that the other assistant's plugin runs, so it is not copied in the repository.
 */
export const pluginFiles: Record<string, string> = {
  '.agents/plugins/marketplace.json': source + '.agents/plugins/marketplace.json',
  ...Object.fromEntries(
    ['plugin.json', 'mcp.json', 'skills/run-app/SKILL.md'].map((name) => [
      plugin + name,
      source + plugin + name,
    ]),
  ),
  [plugin + 'server/tasks-server.mjs']: server + 'tasks-server.mjs',
  [plugin + 'server/job-applier.mjs']: server + 'job-applier.mjs',
}
export const pluginFolder = plugin
/** Its name, and that of the marketplace that holds nothing else. */
export const pluginName = 'job-applier'
