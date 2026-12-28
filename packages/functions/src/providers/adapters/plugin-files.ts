// Both plugins, as folders their apps can install from: where each file goes, and where it comes
// from in the repository. The two run one tools server and tell the main thread the same rules.
// What they share and their one version come from `integrations/main-thread.ts`.
const chatGpt = 'integrations/chatgpt-desktop/'
const claude = 'integrations/claude-desktop/'

/** The plugin's name in both apps, and that of the marketplace that holds nothing else. */
export const pluginName = 'job-applier'
export const pluginId = `${pluginName}@${pluginName}`

/**
 * Of both plugins, their server and the script that calls the app. Raise it with every change to
 * any of them, then run `integrations/main-thread.ts`.
 */
export const pluginVersion = '0.6.10'
/** The header in which a plugin says which version is calling. */
export const pluginHeader = 'x-job-applier-plugin'

/** The header in which a plugin says which chat is calling, in the assistant's own words. */
export const threadHeader = 'x-job-applier-thread'

/**
 * What a chat is told when its plugin is not the one this copy of the app installs: an older copy
 * the assistant still holds, or a chat that began before the update. The same for both assistants.
 * `app` is the one that refuses, because a chat can use either.
 */
export const updateStep = (sent: string | null | undefined, app: string) =>
  `This chat runs ${sent ? `version ${sent} of the Job Applier plugin` : 'an older Job Applier plugin'}, and ${app} needs version ${pluginVersion}. Tell the person to update the Job Applier plugin: press “Update the plugin” in ${app}'s setup, or update it in this assistant's own plugin settings. Then start a new chat.`

/**
 * The apps a chat can use, by the folder each keeps in Application Support. The plugin finds these
 * itself, chat by chat. `job-applier.mjs` holds the same list, and a test compares them.
 */
export const appFolders = { dev: 'Job Applier', rc: 'Job Applier RC' }

/** What the app with this data folder is called. */
export const appName = (root: string) =>
  root.split('/').includes(appFolders.rc) ? appFolders.rc : appFolders.dev

export type PluginSource = {
  /** Where the plugin's own folder is among the files. */
  folder: string
  files: Record<string, string>
}
const under = (folder: string, source: string, names: string[]) =>
  Object.fromEntries(names.map((name) => [folder + name, source + name]))

export const pluginSources = {
  codex: {
    folder: 'plugins/job-applier/',
    files: {
      ...under('', chatGpt, [
        '.agents/plugins/marketplace.json',
        'plugins/job-applier/plugin.json',
        'plugins/job-applier/mcp.json',
        'plugins/job-applier/skills/run-app/SKILL.md',
      ]),
      ...under('plugins/job-applier/server/', claude + 'scripts/', [
        'tasks-server.mjs',
        'job-applier.mjs',
      ]),
    },
  },
  claude: {
    folder: 'job-applier/',
    files: {
      '.claude-plugin/marketplace.json': claude + 'marketplace.json',
      ...under('job-applier/', claude, [
        '.claude-plugin/plugin.json',
        '.mcp.json',
        'agents/browser-worker.md',
        'agents/mail-reader.md',
        'agents/mail-sender.md',
        'agents/scheduler.md',
        'agents/worker.md',
        'hooks/hooks.json',
        'scripts/guard.mjs',
        'scripts/guard.sh',
        'scripts/job-applier.mjs',
        'scripts/run.sh',
        'scripts/tasks-server.mjs',
        'scripts/wait-for-work.mjs',
        'skills/run-app/SKILL.md',
        'skills/run-tasks/SKILL.md',
      ]),
    },
  },
} satisfies Record<string, PluginSource>

/** What a packaged copy carries, each file once and at the same path as in the repository. */
export const carriedFiles = [
  ...new Set(Object.values(pluginSources).flatMap(({ files }) => Object.values(files))),
]
