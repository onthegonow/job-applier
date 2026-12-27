import { join } from 'node:path'
import { ConflictError } from '#pikku/error'
import { fingerprint, pathExists, readPrivate, toolsServer } from '../../job-applier/storage.js'
import type { AppTools } from '../contract.js'
import { thisMac } from '../detect.js'
import { withAppServer } from './codex-connectors.js'
import { ourServer, type Servers } from './codex-servers.js'

// The server always runs on Bun. This package has no types for it.
declare const Bun: { TOML: { parse(text: string): unknown } }

const offered = ['list_app_tools', 'call_app_tool', 'poll_updates', 'acknowledge_updates']

/** What the main thread's own server is started with. */
export const mainThreadServer = () =>
  toolsServer(new URL('../../../../../integrations/claude-desktop/scripts/', import.meta.url))

/** Where Codex and the ChatGPT app keep their settings on this Mac. */
const settingsFolder = () => {
  const { env, home } = thisMac()
  return env.CODEX_HOME || join(home, '.codex')
}

function savedEntry(home: string): Record<string, unknown> | null {
  const file = join(home, 'config.toml')
  if (!pathExists(file)) return null
  const { mcp_servers: servers } = Bun.TOML.parse(readPrivate(file).toString()) as {
    mcp_servers?: Servers
  }
  return servers?.[ourServer] ?? null
}

/** The setup step that gives the person's main thread the app's tools. */
export function codexTools(home?: string): AppTools {
  const folder = () => home ?? settingsFolder()
  const wanted = () => {
    const server = mainThreadServer()
    return server && { ...server, enabled: true, enabled_tools: offered }
  }
  /**
   * The app-server changes its own file and keeps the rest of it, comments included. Each setting
   * is written by itself, so what the person allowed these tools to do without asking stays.
   */
  const write = async (values: Record<string, unknown>) => {
    const edits = Object.entries(values).map(([keyPath, value]) => ({
      keyPath,
      value,
      mergeStrategy: 'replace',
    }))
    await withAppServer((rpc) => rpc('config/batchWrite', { edits, reloadUserConfig: true }), {
      home: folder(),
      timeoutMs: 20_000,
    }).catch(() => {
      throw new ConflictError('The settings were not saved. Open the ChatGPT app and try again.')
    })
  }
  const state = () => {
    try {
      const entry = savedEntry(folder())
      if (!entry) return 'not_connected' as const
      const saved = { enabled: true, ...entry } as Record<string, unknown>
      const same = Object.entries(wanted() ?? { command: null }).every(
        ([key, value]) => fingerprint(saved[key] ?? null) === fingerprint(value),
      )
      return same ? ('connected' as const) : ('needs_ok' as const)
    } catch {
      // Settings that cannot be read are the person's to repair, and are never written over.
      return 'needs_ok' as const
    }
  }
  return {
    state,
    async connect() {
      const entry = wanted()
      if (!entry) throw new ConflictError('This copy of Job Applier has no tools to connect.')
      if (/\/AppTranslocation\/|^\/Volumes\//.test(entry.command))
        throw new ConflictError('Move Job Applier to the Applications folder and open it again.')
      if (state() === 'connected') return
      await write(
        Object.fromEntries(
          Object.entries(entry).map(([key, value]) => [`mcp_servers.${ourServer}.${key}`, value]),
        ),
      )
    },
    async disconnect() {
      if (state() !== 'not_connected') await write({ ['mcp_servers.' + ourServer]: null })
    },
  }
}
