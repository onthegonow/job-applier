import { pikkuScenario } from '#pikku/scenarios'

/** It leaves the main thread in ChatGPT, so it is the last one of its feature. */
export const mainThreadWakeScenario = pikkuScenario<void, void>({
  title: 'The main thread wakes for work and for what needs the person, in Claude and in ChatGPT',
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
    await scenario.when('something needs the person', 'starsAJob', undefined, {
      virtualUser: visitor,
    })
    await scenario.when('schedule 2', 'runsSchedule', { name: 'wakeWaitingThread' })
    await scenario.then('a message', 'hasOneMessage', undefined)
    await scenario.when('schedule 3', 'runsSchedule', { name: 'wakeWaitingThread' })
    await scenario.then('one message', 'hasOneMessage', undefined)
    await scenario.then('the thread reads it', 'threadReadsTheNews', undefined)
  },
})
