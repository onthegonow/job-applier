import { pikkuScenario } from '#pikku/scenarios'

export const onboardingScenario = pikkuScenario<void, void>({
  title: 'A new person sets up the app with their assistant',
  tags: ['empty'],
  func: async (_services, _data, { scenario, virtualUsers }) => {
    const { visitor, assistant } = virtualUsers
    await scenario.given('an empty app', 'appIsEmpty', undefined)
    await scenario.when('sets it up', 'setsTheAppUp', undefined, { virtualUser: assistant })
    await scenario.then('it is set up', 'findsTheAppSetUp', undefined, { virtualUser: visitor })
    await scenario.then('Claude asks less only on a yes', 'letsClaudeAskLess', undefined, {
      virtualUser: visitor,
    })
    const branch = await scenario.when('makes a branch', 'makesABranch', undefined, {
      virtualUser: visitor,
    })
    await scenario.then(
      'a job starts from it',
      'startsAJobFromIt',
      { branchId: branch.branchId },
      { virtualUser: assistant },
    )
  },
})
