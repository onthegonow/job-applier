import { pikkuScenario } from '#pikku/scenarios'

export const outreachScenario = pikkuScenario<void, void>({
  title: 'A person finds people to write to, has approved messages sent, and gets a rule from them',
  tags: ['filled'],
  func: async (_services, _data, { scenario, virtualUsers }) => {
    const { visitor, assistant } = virtualUsers
    await scenario.when('schedule', 'runsSchedule', { name: 'monitorOutreach' })
    await scenario.when(
      'looks at LinkedIn',
      'answersTasks',
      { tasks: ['look at LinkedIn', 'sort the messages'] },
      { virtualUser: assistant },
    )
    await scenario.then('sent by hand', 'seesWhatWasSentByHand', undefined, {
      virtualUser: visitor,
    })
    await scenario.when('asks for people', 'asksForPeople', undefined, { virtualUser: visitor })
    await scenario.when(
      'finds people',
      'answersTasks',
      { tasks: ['find people to write to', 'read where they work', 'write the notes'] },
      { virtualUser: assistant },
    )
    const { messages, invitations } = await scenario.then(
      'somebody new',
      'seesSomebodyNew',
      undefined,
      { virtualUser: visitor },
    )
    const { approvedAt } = await scenario.when('approves', 'approvesAndTakesOneBack', undefined, {
      virtualUser: visitor,
    })
    await scenario.then('nothing goes out at once', 'hasNothingToDo', undefined, {
      virtualUser: assistant,
    })
    const { notes } = await scenario.when(
      'sends two',
      'answersTasks',
      {
        tasks: [
          'send a message',
          'send a message',
          'sort the messages',
          'suggest rules for messages',
        ],
      },
      { virtualUser: assistant },
    )
    await scenario.then('what went out', 'approvedMessagesWentOut', { notes })
    await scenario.then(
      'they are sent',
      'seesTheMessagesSent',
      { approvedAt, messages, invitations },
      { virtualUser: visitor },
    )
    await scenario.then('a rule is learned', 'switchesOnTheLearnedRule', undefined, {
      virtualUser: visitor,
    })
    await scenario.then('nothing is left', 'hasNothingToDo', undefined, { virtualUser: assistant })
  },
})
