import { pikkuScenario } from '#pikku/scenarios'

export const roleExamplesScenario = pikkuScenario<void, { studyId: string }>({
  title: 'A person learns from people who hold the role they want',
  tags: ['filled'],
  func: async (_services, _data, { scenario, virtualUsers }) => {
    const { visitor, assistant } = virtualUsers
    await scenario.given('is signed out of LinkedIn', 'losesTheSignIn', undefined, {
      virtualUser: visitor,
    })
    const { studyId, earlier } = await scenario.when(
      'asks for examples',
      'asksToStudyARole',
      undefined,
      { virtualUser: visitor },
    )
    await scenario.when(
      'finds and reads people',
      'answersTasks',
      {
        tasks: [
          'find people who hold the role',
          'read profiles',
          'read profiles',
          'read profiles',
          'read profiles',
          'read profiles',
          'read own profile',
          // Both follow without a click.
          'comment on the examples',
          'compare with the picks',
        ],
      },
      { virtualUser: assistant },
    )
    await scenario.then(
      'everyone was read',
      'seesEveryoneRead',
      { studyId },
      { virtualUser: visitor },
    )
    await scenario.then('signs in again', 'signsInAgain', undefined, { virtualUser: visitor })
    const { first } = await scenario.then(
      'the suggestions are there',
      'seesTheSuggestions',
      { studyId },
      { virtualUser: visitor },
    )
    await scenario.when('votes', 'votesOnTheExamples', { studyId }, { virtualUser: visitor })
    await scenario.when('decides', 'marksASuggestionDone', { id: first }, { virtualUser: visitor })
    await scenario.then(
      'the decision is kept',
      'findsTheDecisionKept',
      { studyId, id: first, earlier },
      { virtualUser: visitor },
    )
    await scenario.then('nothing is left', 'hasNothingToDo', undefined, { virtualUser: assistant })
    return { studyId }
  },
})
