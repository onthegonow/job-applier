import { pikkuScenario } from '#pikku/scenarios'

export const healthOutreachScenario = pikkuScenario<void, void>({
  title: 'A person writes to a clinic their assistant found',
  tags: ['filled'],
  func: async (_services, _data, { scenario, virtualUsers }) => {
    const { visitor, assistant } = virtualUsers
    const before = await scenario.when('brings clinics', 'bringsClinics', undefined, {
      virtualUser: assistant,
    })
    await scenario.when('writes to one', 'writesToAClinic', undefined, { virtualUser: visitor })
    await scenario.when('brings them again', 'bringsClinicsAgain', undefined, {
      virtualUser: assistant,
    })
    await scenario.then('their own work stays', 'findsTheirClinicAsLeft', before, {
      virtualUser: visitor,
    })
  },
})
