import { pikkuScenario } from '#pikku/scenarios'

export const mailCheckScenario = pikkuScenario<void, void>({
  title: 'A mailbox is chosen, and its new mail is read and moves the applications it is about',
  tags: ['filled'],
  func: async (_services, _data, { scenario, virtualUsers }) => {
    const { visitor, assistant } = virtualUsers
    await scenario.when('looks for mailboxes', 'looksForMailboxes', undefined, {
      virtualUser: visitor,
    })
    await scenario.when(
      'lists the mailboxes',
      'answersTasks',
      { tasks: ['list the mailboxes'] },
      { virtualUser: assistant },
    )
    await scenario.then('chooses one', 'choosesAMailbox', undefined, { virtualUser: visitor })
    const before = await scenario.given('the last check', 'lastCheckWasYesterday', undefined, {
      virtualUser: visitor,
    })
    await scenario.when('schedule 1', 'runsSchedule', { name: 'pollInbox' })
    const first = await scenario.when(
      'reads the mail',
      'answersTasks',
      // One task for each day since the last check.
      { tasks: ['read new mail', 'read new mail'] },
      { virtualUser: assistant },
    )
    await scenario.then('all new mail', 'readsOnlyNewMail', { notes: first.notes })
    const { checkedAt } = await scenario.then('the check ends', 'mailCheckEnds', { since: 0 })
    const { moved } = await scenario.then('what moved', 'seesWhatMoved', before, {
      virtualUser: visitor,
    })
    const filed = await scenario.when(
      'files the unsure one',
      'filesTheUnsureMessage',
      { moved, waiting: before.waiting },
      { virtualUser: visitor },
    )
    // Nothing is due, so the schedule asks nothing. The person's own button does.
    await scenario.when('schedule 2', 'runsSchedule', { name: 'pollInbox' })
    await scenario.then('nothing is due', 'hasNothingToDo', undefined, { virtualUser: assistant })
    await scenario.when('checks now', 'checksTheMailNow', { checkedAt }, { virtualUser: visitor })
    const second = await scenario.when(
      'reads the late message',
      'answersTasks',
      { tasks: ['read late mail'] },
      { virtualUser: assistant },
    )
    await scenario.then('that check ends', 'mailCheckEnds', { since: checkedAt })
    await scenario.then(
      'the late message',
      'seesTheLateMessage',
      { moved: filed.moved, notes: second.notes },
      { virtualUser: visitor },
    )
    await scenario.then('nothing is left', 'hasNothingToDo', undefined, { virtualUser: assistant })
  },
})
