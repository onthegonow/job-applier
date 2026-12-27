import { join } from 'node:path'
import { listFolder, pathExists, readPrivate } from '../../job-applier/storage.js'
import { thisMac } from '../detect.js'
import { chatGptApp } from './apps.js'
import { withAppServer } from './codex-connectors.js'
import { ourServer } from './codex-servers.js'
import { pluginId, pluginName, pluginSources } from './plugin-files.js'
import type { AssistantPlugin } from './plugin-tools.js'

// The server always runs on Bun. This package has no types for it.
declare const Bun: { TOML: { parse(text: string): unknown } }

/** Where Codex and the ChatGPT app keep their settings on this Mac. */
const settingsFolder = () => {
  const { env, home } = thisMac()
  return env.CODEX_HOME || join(home, '.codex')
}

type Settings = {
  plugins?: Record<string, { enabled?: boolean }>
  marketplaces?: Record<string, { source?: string }>
}
function settingsIn(home: string): Settings {
  const file = join(home, 'config.toml')
  return pathExists(file) ? (Bun.TOML.parse(readPrivate(file).toString()) as Settings) : {}
}

type Step = [method: string, params: object]
const forget: Step = ['marketplace/remove', { marketplaceName: pluginName }]

/** The ChatGPT app copies the plugin into its own folder, by version. */
export function codexPlugin(home?: string): AssistantPlugin {
  const folder = () => home ?? settingsFolder()
  /** Has the app-server do each step in turn. It starts no thread, so no model is involved. */
  const ask = (steps: Step[]) =>
    withAppServer(
      async (rpc) => {
        for (const [method, params] of steps) await rpc(method, params)
      },
      { home: folder(), timeoutMs: 25_000 },
    )

  return {
    app: chatGptApp,
    source: pluginSources.codex,
    fit(files, { program, root }) {
      const name = pluginSources.codex.folder + 'mcp.json'
      const config = JSON.parse(files[name])
      const server = config.mcpServers[ourServer]
      server.args[0] = program
      if (root) server.env.JOB_APPLIER_ROOT = root
      return { ...files, [name]: JSON.stringify(config, null, 2) }
    },
    installed(staged) {
      const { plugins, marketplaces } = settingsIn(folder())
      const entry = plugins?.[pluginId]
      if (!entry) return null
      const copies = join(folder(), 'plugins/cache', pluginName, pluginName)
      if (entry.enabled === false) return 'turned_off'
      const source = marketplaces?.[pluginName]?.source
      if (source !== staged) return source ? 'other_copy' : 'unknown'
      // An older version can stay beside the one in use, which is the newest.
      const newest = listFolder(copies)
        .sort((a, b) => a.localeCompare(b, 'en', { numeric: true }))
        .at(-1)
      return { folder: join(copies, newest ?? '') }
    },
    async install(staged) {
      const known = settingsIn(folder()).marketplaces?.[pluginName]
      await ask([
        // Another copy of Job Applier was connected before. One name cannot have two sources.
        ...(known && known.source !== staged ? [forget] : []),
        ['marketplace/add', { source: staged }],
        [
          'plugin/install',
          { marketplacePath: join(staged, '.agents/plugins/marketplace.json'), pluginName },
        ],
      ])
    },
    async remove() {
      const { plugins, marketplaces } = settingsIn(folder())
      const steps: Step[] = [
        ...(plugins?.[pluginId] ? [['plugin/uninstall', { pluginId }] as Step] : []),
        ...(marketplaces?.[pluginName] ? [forget] : []),
      ]
      if (steps.length) await ask(steps)
    },
  }
}
