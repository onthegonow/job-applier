import { pikkuScenario } from '#pikku/scenarios'

export const sessionHealthScenario = pikkuScenario<void, { email: string; userId: string }>({
  title: 'Session health (scenario)',
  tags: ['scenario'],
  func: async (_services, _input, { scenario, virtualUsers }) => {
    const session = await scenario.do(
      'a virtual user signs in and reads their session',
      'getSession',
      {},
      { virtualUser: virtualUsers.visitor },
    )
    return { email: session.email, userId: session.userId }
  },
})
