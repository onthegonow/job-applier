import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { pikkuScenarioStep } from '#pikku/scenarios'
import { claudeApp } from '../../src/providers/adapters/apps.js'
import {
  liveFiles,
  pluginId,
  pluginName,
  pluginVersion as current,
} from '../../src/providers/adapters/plugin-files.js'
import { mainThread as thread } from '../lib/fixtures/areas/assistant.js'
import { asPlugin, type Access } from '../lib/fixtures/flows/assistant.js'
import { dataFolder, file, page, plugin, pluginAccess, put } from '../lib/fixtures/flows/calls.js'
import { guardedFetch } from '../lib/fixtures/flows/folders.js'

type Published = Access & { plugin: { folder: string; files: Record<string, string> } }
const old = '0.0.1'
const manifest = 'app/local/assistant-plugin/claude/job-applier/.claude-plugin/plugin.json'
const caller = { assistant: claudeApp.id, thread }

const setup = async ({ post }: ReturnType<typeof page>, change = {}) => {
  const { assistants, mainThread } = await post('/assistant/setup', change)
  return { claude: assistants.find(({ id }) => id === claudeApp.id)!, mainThread }
}

export const hasAnOldPlugin = pikkuScenarioStep<void, { version: string }>({
  name: 'hasAnOldPlugin',
  description: 'the plugin in Claude is from an earlier version of the app',
  default: async () => {
    put(manifest, JSON.stringify({ name: pluginName, version: old }))
    const source = { source: 'directory', path: dataFolder() + '/local/assistant-plugin/claude' }
    const settings = {
      enabledPlugins: { [pluginId]: true },
      extraKnownMarketplaces: { [pluginName]: { source } },
    }
    put('settings/settings.json', JSON.stringify(settings))
    return { version: old }
  },
})

export const updatesThePlugin = pikkuScenarioStep<void, { version: string }>({
  name: 'updatesThePlugin',
  description: 'is offered the update of the plugin and takes it',
  virtualUser: true,
  default: async (_services, _data, { scenarioStep }) => {
    const app = page(scenarioStep)
    assert.equal((await setup(app)).claude.tools, 'out_of_date', 'Settings offers the update')
    assert.equal((await setup(app, { connect: claudeApp.id })).claude.tools, 'connected')
    assert.equal((await setup(app)).claude.tools, 'connected')
    assert.equal(JSON.parse(file(manifest)!).version, current)
    const { extraKnownMarketplaces } = JSON.parse(file('settings/settings.json')!)
    assert.deepEqual(file('installs.log')?.trim().split('\n'), [
      `uninstall ${pluginId}`,
      `marketplace add ${extraKnownMarketplaces[pluginName].source.path}`,
      `install ${pluginId}`,
    ])
    return { version: current }
  },
})

export const codeForOpenChatsIsPublished = pikkuScenarioStep<void, { files: number }>({
  name: 'codeForOpenChatsIsPublished',
  description: 'the code for open chats is published, each file as it is announced',
  default: async () => {
    const { folder, files } = (pluginAccess() as Published).plugin
    assert.ok(folder.startsWith(current + '-'), folder)
    assert.deepEqual(Object.keys(files).sort(), Object.keys(liveFiles).sort())
    for (const [name, digest] of Object.entries(files)) {
      const text = file(`app/local/assistant-plugin/live/${folder}/${name}`)
      assert.ok(text, `${name} is there`)
      assert.equal(createHash('sha256').update(text).digest('hex'), digest, name)
    }
    return { files: Object.keys(files).length }
  },
})

export const oldChatIsRefused = pikkuScenarioStep<void, { message: string }>({
  name: 'oldChatIsRefused',
  description: 'a chat with the old plugin is refused and told what to do',
  virtualUser: true,
  default: async (_services, _data, { scenarioStep }) => {
    const outdated = asPlugin(pluginAccess(), guardedFetch, thread, old)
    const { status, body } = await outdated('/assistant/thread/read', { caller })
    assert.equal(status, 426)
    const { message } = body as { message: string }
    assert.ok(message.includes(`This chat runs version ${old} of the Job Applier plugin`), message)
    assert.ok(message.includes(`Job Applier needs version ${current}`), message)
    assert.match(message, /press “Update the plugin” in Job Applier's setup/)
    assert.match(message, /Then start a new chat\.$/)
    const { claude, mainThread } = await setup(page(scenarioStep))
    assert.equal(mainThread?.state, 'old_plugin')
    assert.deepEqual([claude.problem, claude.fix], ['old_plugin', 'provider__fixOldPlugin'])
    return { message }
  },
})

export const newChatIsAccepted = pikkuScenarioStep<void, { state: string }>({
  name: 'newChatIsAccepted',
  description: 'a chat with the new plugin is accepted, which ends the warning',
  virtualUser: true,
  default: async (_services, _data, { scenarioStep }) => {
    const now = await plugin().post('/assistant/thread/read', { caller })
    assert.equal(now.status, 200)
    const { mainThread } = await setup(page(scenarioStep))
    assert.equal(mainThread?.state, 'checking')
    return { state: 'checking' }
  },
})
