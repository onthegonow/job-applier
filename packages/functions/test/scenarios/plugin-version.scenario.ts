import { pikkuScenario } from '#pikku/scenarios'

export const pluginVersionScenario = pikkuScenario<void, void>({
  title: 'A person updates the plugin, and a chat with the old one is told to',
  tags: ['filled'],
  func: async (_services, _data, { scenario, virtualUsers }) => {
    const { visitor, assistant } = virtualUsers
    await scenario.given('an old plugin', 'hasAnOldPlugin', undefined)
    await scenario.when('updates it', 'updatesThePlugin', undefined, { virtualUser: visitor })
    await scenario.then('the code is published', 'codeForOpenChatsIsPublished', undefined)
    await scenario.then('an old chat', 'oldChatIsRefused', undefined, { virtualUser: assistant })
    await scenario.then('a new chat', 'newChatIsAccepted', undefined, { virtualUser: assistant })
  },
})
