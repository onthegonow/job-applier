import { join } from 'node:path'
import { ConflictError } from '#pikku/error'
import {
  assistantTools,
  jobApplierPaths,
  listFolder,
  pathExists,
  readPrivate,
  writePrivate,
} from '../../job-applier/storage.js'
import type { AppTools } from '../contract.js'
import { thisMac } from '../detect.js'
import { withAppServer } from './codex-connectors.js'
import { ourServer } from './codex-servers.js'
import { pluginFiles, pluginFolder, pluginName } from './plugin-files.js'

// The server always runs on Bun. This package has no types for it.
declare const Bun: { TOML: { parse(text: string): unknown } }

const pluginId = `${pluginName}@${pluginName}`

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

/**
 * The plugin's files as this copy of the app installs them, or null in a copy that was built
 * without them. Its server is run by this app's own program, so the Mac needs neither Bun nor
 * Node.js, and it is told which data folder is this app's.
 */
export function pluginContents(): Record<string, string> | null {
  const { program, files } = assistantTools(
    pluginFiles,
    new URL('../../../../../', import.meta.url),
  )
  if (!files) return null
  const name = pluginFolder + 'mcp.json'
  const config = JSON.parse(files[name])
  const server = config.mcpServers[ourServer]
  server.args[0] = program
  server.env.JOB_APPLIER_ROOT = jobApplierPaths().root
  return { ...files, [name]: JSON.stringify(config, null, 2) }
}

/**
 * The setup step that gives the person's main thread the app's tools: it has the ChatGPT app
 * install its plugin. That app copies the plugin and changes its own settings, so nothing else in
 * them is touched.
 */
export function codexTools(home?: string): AppTools {
  const folder = () => home ?? settingsFolder()
  // Ordinary files on purpose, as another program reads them. Rebuilt on every connection.
  const staged = () => join(jobApplierPaths().local, 'assistant-plugin')

  /** The installed copy is the one that this copy of the app would install. */
  const current = () => {
    const copies = join(folder(), 'plugins/cache', pluginName, pluginName)
    const contents = pluginContents()
    const versions = listFolder(copies)
    return (
      !!contents &&
      versions.length === 1 &&
      Object.entries(contents)
        .filter(([name]) => name.startsWith(pluginFolder))
        .every(([name, text]) => {
          const file = join(copies, versions[0], name.slice(pluginFolder.length))
          return pathExists(file) && readPrivate(file).toString() === text
        })
    )
  }
  const state = () => {
    try {
      const entry = settingsIn(folder()).plugins?.[pluginId]
      if (!entry) return 'not_connected' as const
      return entry.enabled !== false && current() ? ('connected' as const) : ('needs_ok' as const)
    } catch {
      // Settings that cannot be read are the person's to repair, and are never written over.
      return 'needs_ok' as const
    }
  }
  /** Has the app-server do each step in turn. It starts no thread, so no model is involved. */
  const ask = (steps: [method: string, params: object][]) =>
    withAppServer(
      async (rpc) => {
        for (const [method, params] of steps) await rpc(method, params)
      },
      { home: folder(), timeoutMs: 25_000 },
    ).catch(() => {
      throw new ConflictError(
        'ChatGPT did not accept the change. Open the ChatGPT app, finish any update and try again.',
      )
    })
  const forget: [string, object] = ['marketplace/remove', { marketplaceName: pluginName }]

  return {
    state,
    async connect() {
      const contents = pluginContents()
      if (!contents) throw new ConflictError('This copy of Job Applier has no plugin to install.')
      if (/\/AppTranslocation\/|"\/Volumes\//.test(contents[pluginFolder + 'mcp.json']))
        throw new ConflictError('Move Job Applier to the Applications folder and open it again.')
      if (state() === 'connected') return
      for (const [name, text] of Object.entries(contents)) writePrivate(join(staged(), name), text)
      const known = settingsIn(folder()).marketplaces?.[pluginName]
      await ask([
        // Another copy of Job Applier was connected before. One name cannot have two sources.
        ...(known && known.source !== staged() ? [forget] : []),
        ['marketplace/add', { source: staged() }],
        [
          'plugin/install',
          { marketplacePath: join(staged(), '.agents/plugins/marketplace.json'), pluginName },
        ],
      ])
    },
    async disconnect() {
      const { plugins, marketplaces } = settingsIn(folder())
      const steps: [string, object][] = [
        ...(plugins?.[pluginId] ? [['plugin/uninstall', { pluginId }] as [string, object]] : []),
        ...(marketplaces?.[pluginName] ? [forget] : []),
      ]
      if (steps.length) await ask(steps)
    },
  }
}
