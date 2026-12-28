// Finds the code that a running program of this plugin uses. A chat keeps the program it started
// with, from whatever copy of the plugin that was, while the app is updated. So the app publishes
// the code of its own version in its data folder and names it beside its address, and this loads
// what is named there now. Only this file, the program that uses it and its own copy of how to find
// an app stay as old as the chat.
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { access, appOf } from './job-applier.mjs'
import * as own from './tasks.mjs'

const loaded = new Map()
let lastGood = own

/** Loads published code, only if every file is there and whole: a failed import can stay failed. */
async function load(folder, files) {
  for (const [name, digest] of Object.entries(files)) {
    if (!/^[\w-]+\.mjs$/.test(name)) throw new Error('Unexpected file')
    const text = readFileSync(join(folder, name))
    if (createHash('sha256').update(text).digest('hex') !== digest) throw new Error('Damaged file')
  }
  return import(pathToFileURL(join(folder, 'tasks.mjs')).href)
}

/**
 * The code for the app of these chats. `problem` says that the app's own could not be loaded, so
 * this is the last that could. An app that publishes none gets this plugin's own.
 */
export async function current(chats) {
  let root, published
  try {
    root = appOf(chats).root
    published = access(root).plugin
  } catch {
    // The call itself says that the app is not there, or that the choice of app is damaged.
    return { code: lastGood }
  }
  if (!published) return { code: own }
  try {
    const { folder, files } = published
    if (!/^[\w-][\w.-]*$/.test(folder)) throw new Error('Unexpected folder')
    const path = join(root, 'local/assistant-plugin/live', folder)
    if (!loaded.has(path)) loaded.set(path, await load(path, files))
    lastGood = loaded.get(path)
    return { code: lastGood }
  } catch {
    return {
      code: lastGood,
      problem: `The plugin files that Job Applier keeps in its data folder are missing or damaged, so this chat still runs version ${lastGood.version} of them. Tell the person to quit Job Applier and open it again, which writes them again. This chat then goes on by itself.`,
    }
  }
}
