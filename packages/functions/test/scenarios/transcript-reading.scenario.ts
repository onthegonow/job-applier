import { pikkuScenario } from '#pikku/scenarios'

export const transcriptReadingScenario = pikkuScenario<void, void>({
  title: 'A person adds the transcript of an interview and learns what to prepare',
  tags: ['filled'],
  func: async (_services, _data, { scenario, virtualUsers }) => {
    const { visitor, assistant } = virtualUsers
    await scenario.given('a résumé', 'hasAUsResume', undefined)
    const { interviewId, before } = await scenario.when(
      'adds the transcript',
      'addsATranscript',
      undefined,
      { virtualUser: visitor },
    )
    const { prompts } = await scenario.when(
      'reads and scores it',
      'answersTasks',
      { tasks: ['read the transcript', 'score the interview'] },
      { virtualUser: assistant },
    )
    await scenario.then('the tasks were right', 'tasksHoldTheWholeCall', { prompts })
    await scenario.then(
      'it is scored',
      'seesTheInterviewScored',
      { interviewId },
      { virtualUser: visitor },
    )
    await scenario.then(
      'what to prepare',
      'seesWhatToPrepare',
      { interviewId, before },
      { virtualUser: visitor },
    )
    await scenario.then('nothing is left', 'hasNothingToDo', undefined, { virtualUser: assistant })
  },
})
