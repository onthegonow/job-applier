import { pikkuScenario } from '#pikku/scenarios'

export const interviewReplyScenario = pikkuScenario<void, void>({
  title: 'A person answers an interview request with a reply the assistant drafted',
  tags: ['filled'],
  func: async (_services, _data, { scenario, virtualUsers }) => {
    const { visitor, assistant } = virtualUsers
    await scenario.given('a request', 'gotAnInterviewRequest', undefined, { virtualUser: visitor })
    await scenario.when('schedule 1', 'runsSchedule', { name: 'pollInbox' })
    await scenario.when(
      'drafts a reply',
      'answersTasks',
      { tasks: ['propose a reply'] },
      { virtualUser: assistant },
    )
    const draft = await scenario.then('is asked', 'isAskedAboutTheReply', undefined, {
      virtualUser: visitor,
    })
    await scenario.then(
      'is shown it',
      'isShownTheReply',
      { id: draft.id },
      { virtualUser: visitor },
    )
    const saved = await scenario.when('edits it', 'editsTheReply', draft, { virtualUser: visitor })
    await scenario.then('nothing is sent before the yes', 'hasNothingToDo', undefined, {
      virtualUser: assistant,
    })
    const { id } = await scenario.when('approves it', 'approvesTheReply', saved, {
      virtualUser: visitor,
    })
    const { prompts } = await scenario.when(
      'sends it once',
      'answersTasks',
      { tasks: ['send the reply', 'look in the sent mail'] },
      { virtualUser: assistant },
    )
    await scenario.then('the approved text', 'approvedTextWasSent', { prompts })
    await scenario.then('it is sent', 'seesTheReplySent', { id }, { virtualUser: visitor })
    // The next look at the mail finds the same request, and starts nothing for it.
    await scenario.when('schedule 2', 'runsSchedule', { name: 'pollInbox' })
    await scenario.then('nothing is left', 'hasNothingToDo', undefined, { virtualUser: assistant })
    await scenario.then('still one reply', 'seesTheReplySent', { id }, { virtualUser: visitor })
  },
})
