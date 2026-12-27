import { join } from 'node:path'
import { ConflictError } from '#pikku/error'
import {
  jobApplierPaths,
  listFolder,
  pathExists,
  readJson,
  runProgram,
} from '../../job-applier/storage.js'
import { thisMac } from '../detect.js'
import { claudeApp } from './apps.js'
import { pluginId, pluginName, pluginSources } from './plugin-files.js'
import type { AssistantPlugin } from './plugin-tools.js'

type Settings = {
  enabledPlugins?: Record<string, boolean>
  extraKnownMarketplaces?: Record<string, { source?: { path?: string } }>
}

/** Names the program that installs plugins, for tests and development. */
const override = 'JOB_APPLIER_CLAUDE_BIN'
const inside = 'claude.app/Contents/MacOS/claude'
/**
 * The program that installs plugins. The Claude app downloads its own when its Code tab is first
 * opened, and that place is not documented, so a separately installed one will do too: both write
 * the settings that the app reads. It is only ever run as `plugin`, which starts no session.
 */
/**
 * Where the Claude app keeps the program it downloads, newest version first. It has kept it both
 * straight in the version's folder and in a folder of its own inside that one.
 */
export function downloadedPrograms(support: string, list = listFolder) {
  const all = join(support, 'claude-code')
  // The folder also holds plain files, which cannot be listed.
  const builds = (version: string) => {
    try {
      return list(join(all, version))
    } catch {
      return []
    }
  }
  return list(all)
    .sort((a, b) => b.localeCompare(a, 'en', { numeric: true }))
    .flatMap((version) => [
      join(all, version, inside),
      ...builds(version).map((build) => join(all, version, build, inside)),
    ])
}

function pluginProgram() {
  const { env, home, exists } = thisMac()
  const named = env[override]
  if (named) return exists(named) ? named : null
  const support = join(home, 'Library/Application Support/Claude')
  return (
    [
      ...downloadedPrograms(support),
      ...['a', 'b'].map((slot) => join(support, 'claude-code-fixed', slot, inside)),
      join(home, '.local/bin/claude'),
      '/opt/homebrew/bin/claude',
    ].find((path) => exists(path)) ?? null
  )
}

const quoted = (text: string) => `'${text.replaceAll("'", `'\\''`)}'`

/**
 * The Claude app runs a plugin of a local marketplace from its own folder, which is `staged`. The
 * settings are those of the person, which the app's local sessions read:
 * https://code.claude.com/docs/en/plugins/install.md
 */
export function claudePlugin(home?: string): AssistantPlugin {
  const own = () => home ?? thisMac().env.CLAUDE_CONFIG_DIR
  const settings = (): Settings => {
    const file = join(own() || join(thisMac().home, '.claude'), 'settings.json')
    return pathExists(file) ? readJson<Settings>(file) : {}
  }
  const known = () => settings().extraKnownMarketplaces?.[pluginName]?.source
  /** Every copy of the plugin the settings name. Two at once would do everything twice. */
  const copies = () =>
    Object.keys(settings().enabledPlugins ?? {}).filter((key) => key.startsWith(pluginName + '@'))

  async function run(steps: string[][]) {
    if (!steps.length) return
    const binary = pluginProgram()
    if (!binary)
      throw new ConflictError(
        'The Claude app has not set up its Code tab yet. Open Claude, choose Code once, then try again.',
      )
    const folder = own()
    const env = { DISABLE_AUTOUPDATER: '1', ...(folder && { CLAUDE_CONFIG_DIR: folder }) }
    for (const step of steps)
      await runProgram(
        { binary, args: ['plugin', ...step], cwd: jobApplierPaths().root, env },
        25_000,
      )
  }
  const uninstall = () => copies().map((key) => ['uninstall', key])
  const forget = ['marketplace', 'remove', pluginName]

  return {
    app: claudeApp,
    source: pluginSources.claude,
    fit(files, { program, root }) {
      const name = pluginSources.claude.folder + 'scripts/run.sh'
      const script = files[name]
        .replace(/^app=''$/m, () => 'app=' + quoted(program))
        .replace(/^root=''$/m, () => 'root=' + quoted(root ?? ''))
      return { ...files, [name]: script }
    },
    installed(staged) {
      if (!copies().length) return null
      // One that is turned off does nothing, so it does not matter beside one that is on.
      const on = copies().filter((key) => settings().enabledPlugins?.[key])
      if (!on.length) return 'turned_off'
      if (on.length > 1 || on[0] !== pluginId) return 'other_copy'
      const path = known()?.path
      if (path !== staged) return path ? 'other_copy' : 'unknown'
      return { folder: join(staged, pluginSources.claude.folder) }
    },
    async install(staged) {
      const source = known()
      await run([
        ...uninstall(),
        ...(source && source.path !== staged ? [forget] : []),
        ['marketplace', 'add', staged],
        ['install', pluginId],
      ])
    },
    remove: () => run([...uninstall(), ...(known() ? [forget] : [])]),
  }
}
