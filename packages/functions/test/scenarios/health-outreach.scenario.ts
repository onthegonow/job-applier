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
    await scenario.when('looks for more', 'asksForClinics', undefined, { virtualUser: visitor })
    // The one that seems to prescribe GLP-1 comes first, whatever its place in the results.
    const read = 'read a clinic’s website'
    const tasks = ['find clinics', read, 'find a clinic’s contact', 'write to a clinic', read]
    await scenario.when('searches', 'answersTasks', { tasks }, { virtualUser: assistant })
    await scenario.then('new clinics', 'seesTheClinicsFound', undefined, { virtualUser: visitor })
    await scenario.then('nothing is left', 'hasNothingToDo', undefined, { virtualUser: assistant })
  },
})
