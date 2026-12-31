import { pikkuScenario } from '#pikku/scenarios'

export const formFillScenario = pikkuScenario<void, void>({
  title: 'A person approves answers and has an application form filled',
  tags: ['filled'],
  func: async (_services, _data, { scenario, virtualUsers }) => {
    const { visitor, assistant } = virtualUsers
    await scenario.given('saved answers', 'hasSavedAnswers', undefined)
    const reading = await scenario.when('asks to read it', 'asksToReadTheForm', undefined, {
      virtualUser: visitor,
    })
    await scenario.when(
      'reads it and compares the questions',
      'answersTasks',
      { tasks: ['read the form', 'compare the questions'] },
      { virtualUser: assistant },
    )
    const { formId } = await scenario.then('the questions', 'seesTheQuestions', reading, {
      virtualUser: visitor,
    })
    await scenario.when(
      'agrees to privacy terms once',
      'agreesToPrivacyTerms',
      { formId },
      { virtualUser: visitor },
    )
    const { answerIds } = await scenario.when(
      'approves the answers',
      'approvesTheAnswers',
      { formId },
      { virtualUser: visitor },
    )
    await scenario.then('nothing is entered before that is asked', 'hasNothingToDo', undefined, {
      virtualUser: assistant,
    })
    const { requestId } = await scenario.when(
      'asks to fill it',
      'asksToFillTheForm',
      { formId, answerIds },
      { virtualUser: visitor },
    )
    const { notes } = await scenario.when(
      'fills it',
      'answersTasks',
      { tasks: ['fill the form'] },
      { virtualUser: assistant },
    )
    await scenario.then('what was entered', 'onlyApprovedAnswersWereEntered', { notes })
    await scenario.then(
      'it waits for the person',
      'findsItReadyToSubmit',
      { formId, answerIds, requestId },
      { virtualUser: visitor },
    )
    await scenario.then('nothing is left', 'hasNothingToDo', undefined, { virtualUser: assistant })
  },
})
