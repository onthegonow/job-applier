// The plugin in Claude is older than the app. The person presses “Update the plugin”, and a chat that
// still runs the old one is told what to do.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { claudeApp } from '../../src/providers/adapters/apps.js'
import {
  liveFiles,
  pluginId,
  pluginName,
  pluginVersion as current,
} from '../../src/providers/adapters/plugin-files.js'
import { claudeProgram } from '../lib/fixtures/assistant-programs.js'
import { guardedFetch } from '../lib/fixtures/flow-app.js'
import { asPlugin, type Access } from './assistant.js'
import type { Flow } from './runner.js'

type Published = Access & { plugin: { folder: string; files: Record<string, string> } }
const old = '0.0.1'
const installedPlugin = 'app/local/assistant-plugin/claude/'
const manifest = installedPlugin + 'job-applier/.claude-plugin/plugin.json'

export const pluginVersion: Flow = {
  name: 'plugin-version',
  title: 'A person updates the plugin, and a chat with the old one is told to',
  async prepare({ root, env, program, put }) {
    env.JOB_APPLIER_CLAUDE_BIN = program('claude-installer', claudeProgram)
    // What an earlier version of the app installed.
    put(manifest, JSON.stringify({ name: pluginName, version: old }))
    const source = { source: 'directory', path: root + '/local/assistant-plugin/claude' }
    const settings = {
      enabledPlugins: { [pluginId]: true },
      extraKnownMarketplaces: { [pluginName]: { source } },
    }
    put('settings/settings.json', JSON.stringify(settings))
  },
  async run({ api, assistant, file, plugin, step }) {
    const setup = async (change = {}) => {
      const { assistants, mainThread } = await api.post('/assistant/setup', change)
      return { claude: assistants.find(({ id }) => id === claudeApp.id)!, mainThread }
    }

    await step('update the plugin', async () => {
      assert.equal((await setup()).claude.tools, 'out_of_date', 'Settings offers the update')
      assert.equal((await setup({ connect: claudeApp.id })).claude.tools, 'connected')
      assert.equal((await setup()).claude.tools, 'connected')
      assert.equal(JSON.parse(file(manifest)!).version, current)
      assert.deepEqual(file('installs.log')?.trim().split('\n'), [
        `uninstall ${pluginId}`,
        `marketplace add ${JSON.parse(file('settings/settings.json')!).extraKnownMarketplaces[pluginName].source.path}`,
        `install ${pluginId}`,
      ])
    })

    const access = JSON.parse(file('app/local/assistant-access.json')!) as Published
    await step('the code for open chats is published', async () => {
      const { folder, files } = access.plugin
      assert.ok(folder.startsWith(current + '-'), folder)
      assert.deepEqual(Object.keys(files).sort(), Object.keys(liveFiles).sort())
      for (const [name, digest] of Object.entries(files)) {
        const text = file(`app/local/assistant-plugin/live/${folder}/${name}`)
        assert.ok(text, `${name} is there`)
        assert.equal(createHash('sha256').update(text).digest('hex'), digest, name)
      }
    })

    await step('a chat with the old plugin is refused', async () => {
      const outdated = asPlugin(access, guardedFetch, assistant.thread, old)
      const caller = { assistant: claudeApp.id, thread: assistant.thread }
      const { status, body } = await outdated('/assistant/thread/read', { caller })
      assert.equal(status, 426)
      const { message } = body as { message: string }
      assert.ok(
        message.includes(`This chat runs version ${old} of the Job Applier plugin`),
        message,
      )
      assert.ok(message.includes(`Job Applier needs version ${current}`), message)
      assert.match(message, /press “Update the plugin” in Job Applier's setup/)
      assert.match(message, /Then start a new chat\.$/)
      const { claude, mainThread } = await setup()
      assert.equal(mainThread?.state, 'old_plugin')
      assert.deepEqual([claude.problem, claude.fix], ['old_plugin', 'provider__fixOldPlugin'])

      const now = await plugin('/assistant/thread/read', { caller })
      assert.equal(now.status, 200)
      assert.equal((await setup()).mainThread?.state, 'checking', 'the new plugin ends it')
    })
  },
}
