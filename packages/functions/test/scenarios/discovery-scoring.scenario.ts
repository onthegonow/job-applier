import { pikkuScenario } from '#pikku/scenarios'

export const discoveryScoringScenario = pikkuScenario<void, void>({
  title: 'Found postings are saved, scored and listed, also by the app’s own search',
  tags: ['filled'],
  func: async (_services, _data, { scenario, virtualUsers }) => {
    const { visitor, assistant } = virtualUsers
    await scenario.given('no own weights', 'hasNoOwnWeights', undefined)
    const { jobs, toScore } = await scenario.when('ranks', 'ranksWhatMatters', undefined, {
      virtualUser: visitor,
    })
    // Said in one go, so every job is placed and scored by one answer.
    const { trackId } = await scenario.when('names a track', 'namesATrack', undefined, {
      virtualUser: visitor,
    })
    const batch = await scenario.when('takes them in', 'takesInThePostings', undefined, {
      virtualUser: assistant,
    })
    const { batchId, jobIds } = await scenario.when('saves them', 'savesTheBatch', batch, {
      virtualUser: assistant,
    })
    const scored = toScore + jobIds.length
    const { asked } = await scenario.when(
      'scores them',
      'scoresTheJobs',
      { scored, again: jobIds.length },
      { virtualUser: assistant },
    )
    const { listed } = await scenario.then(
      'they are listed',
      'findsTheJobsListed',
      { batchId, jobIds, asked, jobs, toScore },
      { virtualUser: visitor },
    )
    await scenario.then(
      'they are in the track',
      'findsJobsInTheTrack',
      { batchId, jobIds, trackId },
      { virtualUser: visitor },
    )
    await scenario.when(
      'archives one by mistake',
      'archivesAndRestores',
      { batchId, jobIds },
      { virtualUser: visitor },
    )
    await scenario.when(
      'stars one',
      'starsAndTakesItBack',
      { batchId, jobIds },
      { virtualUser: visitor },
    )
    const repeated = await scenario.when('the same batch', 'savesTheBatch', batch, {
      virtualUser: assistant,
    })
    await scenario.then('nothing is asked twice', 'hasNothingToDo', undefined, {
      virtualUser: assistant,
    })
    await scenario.then('nothing changed', 'sameBatchChangesNothing', {
      before: jobIds,
      now: repeated.jobIds,
      scored,
      listed,
    })
    await scenario.when(
      'writes notes',
      'writesNotesOnThePostings',
      { batchId, jobIds },
      { virtualUser: assistant },
    )
    // They state the pay and the way of working, so the scores are asked for once more.
    const second = await scenario.when(
      'scores them again',
      'scoresTheJobs',
      { scored, again: jobIds.length },
      { virtualUser: assistant },
    )
    await scenario.then(
      'the notes are listed',
      'findsTheNotesInTheList',
      { batchId, jobIds, asked: second.asked },
      { virtualUser: visitor },
    )
    const { added } = await scenario.when('searches', 'searchesNow', undefined, {
      virtualUser: visitor,
    })
    const last = await scenario.when(
      'scores the new ones',
      'scoresTheJobs',
      { scored: scored + added, again: added },
      { virtualUser: assistant },
    )
    await scenario.then(
      'one is for a client',
      'learnsWhoHires',
      { asked: last.asked },
      { virtualUser: assistant },
    )
    await scenario.then('nothing is left', 'hasNothingToDo', undefined, { virtualUser: assistant })
  },
})
