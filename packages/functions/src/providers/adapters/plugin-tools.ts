import { join } from 'node:path'
import { ConflictError } from '#pikku/error'
import {
  assistantTools,
  jobApplierPaths,
  pathExists,
  readPrivate,
  writePrivate,
} from '../../job-applier/storage.js'
import type { AppTools } from '../contract.js'
import { homeFolder } from '../detect.js'
import type { AssistantApp } from './apps.js'
import { appFolders, type PluginSource } from './plugin-files.js'

type Files = Record<string, string>
/**
 * What a plugin has to know of this Mac: the app's own program, and its data folder unless that is
 * one the plugin finds itself. Naming a usual folder would hold every chat to one app.
 */
export type ThisCopy = { program: string; root: string | null }

/** The data folder to write into the plugin, or null for one it finds itself. */
export function unusualFolder(root: string, home = homeFolder()): string | null {
  const support = join(home, 'Library/Application Support')
  return Object.values(appFolders).some((name) => join(support, name, 'Data') === root)
    ? null
    : root
}

type Unusable = 'turned_off' | 'other_copy' | 'unknown'
/** What is different about each assistant's plugin. The rest is `pluginTools`. */
export type AssistantPlugin = {
  app: AssistantApp
  source: PluginSource
  /** Writes this copy's paths into the files that need them. */
  fit: (files: Files, copy: ThisCopy) => Files
  /**
   * What the assistant's own settings say, without starting it: null when they name no such plugin.
   * A folder is where it runs the plugin from. Otherwise it is why that is not the one in `staged`.
   * It throws when the settings cannot be read.
   */
  installed: (staged: string) => { folder: string } | Unusable | null
  /** Has the assistant's own program install what is in `staged`, in place of any other copy. */
  install: (staged: string) => Promise<void>
  remove: () => Promise<void>
}

/**
 * The files as this copy of the app installs them, or null in a copy that was built without them.
 * The plugin runs on this app's own program, so the Mac needs neither Bun nor Node.js.
 */
export function pluginContents({ source, fit }: AssistantPlugin): Files | null {
  const { program, files } = assistantTools(
    source.files,
    new URL('../../../../../', import.meta.url),
  )
  return files && fit(files, { program, root: unusualFolder(jobApplierPaths().root) })
}

/**
 * The setup step that gives an assistant the app's plugin. The assistant's own program installs it
 * and changes its own settings, so nothing here writes to them.
 */
export function pluginTools(plugin: AssistantPlugin): AppTools {
  const { app, source } = plugin
  // Ordinary files on purpose, as another program reads them. Rebuilt on every connection.
  const staged = () => join(jobApplierPaths().local, 'assistant-plugin', app.id)

  /** That folder holds the plugin that this copy of the app would install. */
  const isCurrent = (folder: string) =>
    Object.entries(pluginContents(plugin) ?? { [source.folder]: '' })
      .filter(([name]) => name.startsWith(source.folder))
      .every(([name, text]) => {
        const file = join(folder, name.slice(source.folder.length))
        return pathExists(file) && readPrivate(file).toString() === text
      })
  const state = () => {
    try {
      const found = plugin.installed(staged())
      if (!found) return 'not_connected' as const
      if (typeof found === 'string') return found
      return isCurrent(found.folder) ? ('connected' as const) : ('out_of_date' as const)
    } catch {
      // Settings that cannot be read are the person's to repair, and are never written over.
      return 'unknown' as const
    }
  }
  const change = (work: () => Promise<void>) =>
    work().catch((error: unknown) => {
      if (error instanceof ConflictError) throw error
      throw new ConflictError(
        `${app.name} did not accept the change. Open the ${app.name} app, finish any update and try again.`,
      )
    })

  return {
    state,
    async connect() {
      const contents = pluginContents(plugin)
      if (!contents) throw new ConflictError('This copy of Job Applier has no plugin to install.')
      if (/^\/Volumes\/|\/AppTranslocation\//.test(assistantTools({}, new URL('file:///')).program))
        throw new ConflictError('Move Job Applier to the Applications folder and open it again.')
      if (state() === 'connected') return
      for (const [name, text] of Object.entries(contents)) writePrivate(join(staged(), name), text)
      await change(async () => {
        await plugin.install(staged())
        if (state() !== 'connected') throw Error('Not installed')
      })
    },
    disconnect: () => change(plugin.remove),
  }
}
