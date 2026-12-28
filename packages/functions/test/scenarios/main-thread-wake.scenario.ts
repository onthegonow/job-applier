import { pikkuScenario } from '#pikku/scenarios'

/** It leaves the main thread in ChatGPT, so it is the last one of its feature. */
export const mainThreadWakeScenario = pikkuScenario<void, void>({
  title: 'The main thread wakes when work appears, in Claude and in ChatGPT',
  tags: ['filled'],
  func: async (_services, _data, { scenario, virtualUsers }) => {
    const { visitor, assistant } = virtualUsers
    await scenario.when('a task wakes Claude', 'waiterWakesTheChat', undefined, {
      virtualUser: visitor,
    })
    await scenario.when(
      'answers it',
      'answersTasks',
      { tasks: ['check that it works'] },
      { virtualUser: assistant },
    )
    await scenario.then('Claude is ready', 'seesClaudeReady', undefined, { virtualUser: visitor })
    await scenario.when('moves to ChatGPT', 'movesToChatGpt', undefined, { virtualUser: visitor })
    await scenario.when('schedule 1', 'runsSchedule', { name: 'wakeWaitingThread' })
    await scenario.then('nothing is new', 'hasNoMessage', undefined)
    const { looks } = await scenario.when('something happens', 'aStudyFails', undefined, {
      virtualUser: visitor,
    })
    // Both schedules run every few minutes. The first may look just before the run has ended.
    let found = false
    for (const look of looks) {
      if (!found) {
        await scenario.when(`schedule 2 of look ${look}`, 'runsSchedule', { name: 'pollOutcomes' })
        await scenario.when(`schedule 3 of look ${look}`, 'runsSchedule', {
          name: 'wakeWaitingThread',
        })
        const now = await scenario.then(`look ${look}`, 'looksForAMessage', undefined)
        found = now.found
      }
    }
    await scenario.when('schedule 4', 'runsSchedule', { name: 'wakeWaitingThread' })
    await scenario.then('one message', 'hasOneMessage', undefined)
    await scenario.then('the thread reads it', 'threadReadsWhatHappened', undefined)
  },
})
