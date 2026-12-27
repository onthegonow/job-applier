import { join } from 'node:path'
import { programOf } from '../detect.js'
import { claudeApp } from './apps.js'
import { claudePlugin } from './claude-plugin.js'
import { pluginId, pluginName } from './plugin-files.js'
import { pluginContents } from './plugin-tools.js'

// What `bun run dev:copy --onboarding` needs of the one assistant whose plugin can be loaded for a
// single chat. The other assistant's plugin is always the installed one.
const pluginPath = 'local/assistant-plugin/claude'

/**
 * The plugin as the app would install it, tied to the data folder that `JOB_APPLIER_ROOT` names,
 * and settings of the folder's own that name it. The person's settings are not involved.
 */
export function onboardingFiles(folder: string): Record<string, string> {
  const files = pluginContents(claudePlugin())
  if (!files) throw new Error('This checkout has no plugin files.')
  const settings = {
    enabledPlugins: { [pluginId]: true },
    extraKnownMarketplaces: {
      [pluginName]: { source: { source: 'directory', path: join(folder, pluginPath) } },
    },
  }
  return {
    ...Object.fromEntries(
      Object.entries(files).map(([name, text]) => [join(pluginPath, name), text]),
    ),
    'claude/settings.json': JSON.stringify(settings, null, 2),
  }
}

/** Shows the server one assistant, and leaves it unable to change that assistant's settings. */
export function onboardingAssistant(folder: string): Record<string, string> {
  const program = programOf(claudeApp)
  if (!program) throw new Error('This test needs the Claude app, which is not installed.')
  return {
    // Naming one assistant hides the other, so no ChatGPT turn starts.
    [claudeApp.override]: program,
    CLAUDE_CONFIG_DIR: join(folder, 'claude'),
    // No such program: installing or removing the plugin is refused, and the real one stays.
    JOB_APPLIER_CLAUDE_BIN: join(folder, 'no-plugin-installer'),
  }
}

/** Starts a chat that uses the folder's plugin in place of the installed one. */
export const onboardingThread = (folder: string) =>
  `claude --plugin-dir '${join(folder, pluginPath, 'job-applier')}'`
