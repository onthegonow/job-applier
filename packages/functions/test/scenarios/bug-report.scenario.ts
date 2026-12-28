import { pikkuScenario } from '#pikku/scenarios'

export const bugReportScenario = pikkuScenario<void, void>({
  title: 'A person reports a bug, and only what they read is sent',
  tags: ['filled'],
  func: async (_services, _data, { scenario, virtualUsers }) => {
    const { visitor } = virtualUsers
    await scenario.given('reports are received', 'bugReportsAreReceived', undefined)
    const read = await scenario.when('reads the details', 'readsTheBugDetails', undefined, {
      virtualUser: visitor,
    })
    await scenario.then('sends it', 'sendsTheReportOnce', read, { virtualUser: visitor })
    await scenario.then('sends only words', 'sendsAReportWithoutDetails', undefined, {
      virtualUser: visitor,
    })
  },
})
