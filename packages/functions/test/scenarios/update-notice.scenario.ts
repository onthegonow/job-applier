import { pikkuScenario } from '#pikku/scenarios'

export const updateNoticeScenario = pikkuScenario<void, void>({
  title: 'A person sees that a new version is there',
  tags: ['filled'],
  func: async (_services, _data, { scenario, virtualUsers }) => {
    const { visitor } = virtualUsers
    const versions = await scenario.given('no notice', 'seesNoNotice', undefined, {
      virtualUser: visitor,
    })
    await scenario.when('a version is found', 'macAppFindsAVersion', versions)
    await scenario.then('no version, no change', 'refusesWhatIsNoVersion', versions)
    await scenario.then('the notice goes', 'noticeGoesOnceInstalled', versions)
  },
})
