import { pikkuScenario } from '#pikku/scenarios'

export const tailoringScenario = pikkuScenario<void, { jobId: string }>({
  title:
    'A person gets a job’s résumé, cover letter, PDFs and prepared application, reads it all after submitting, and has their wording used for the next job',
  tags: ['filled'],
  func: async (_services, _data, { scenario, virtualUsers }) => {
    const { visitor, assistant } = virtualUsers
    await scenario.given('main résumés', 'hasMainResumes', undefined)
    const { jobId, resumeId, pdf } = await scenario.when(
      'adds the job',
      'addsTheJob',
      { company: 'Zorblatt & Co' },
      { virtualUser: assistant },
    )
    await scenario.when(
      'reads the requirements',
      'answersTasks',
      { tasks: ['read the requirements', 'check the résumé'] },
      { virtualUser: assistant },
    )
    await scenario.when('edits a line', 'editsTheResume', { jobId }, { virtualUser: visitor })
    const resume = await scenario.when(
      'asks for the résumé',
      'asksForADocument',
      { jobId, document: 'resume' },
      { virtualUser: visitor },
    )
    await scenario.when(
      'tailors the résumé',
      'answersTasks',
      { tasks: ['check the résumé', 'write the résumé', 'review the résumé'] },
      { virtualUser: assistant },
    )
    await scenario.then(
      'the résumé waits',
      'isAskedToApprove',
      { jobId, document: 'resume', runId: resume.runId },
      { virtualUser: visitor },
    )
    await scenario.when(
      'answers its question',
      'answersTheQuestion',
      { jobId, document: 'resume', runId: resume.runId },
      { virtualUser: visitor },
    )
    await scenario.when(
      'approves the résumé',
      'approvesTheDocument',
      { jobId, document: 'resume', runId: resume.runId },
      { virtualUser: visitor },
    )
    const letter = await scenario.when(
      'asks for the letter',
      'asksForADocument',
      { jobId, document: 'letter' },
      { virtualUser: visitor },
    )
    await scenario.when(
      'writes the letter',
      'answersTasks',
      { tasks: ['write the letter', 'review the letter'] },
      { virtualUser: assistant },
    )
    await scenario.then(
      'the letter waits',
      'isAskedToApprove',
      { jobId, document: 'letter', runId: letter.runId },
      { virtualUser: visitor },
    )
    await scenario.when(
      'approves the letter',
      'approvesTheDocument',
      { jobId, document: 'letter', runId: letter.runId },
      { virtualUser: visitor },
    )
    await scenario.then(
      'both are saved',
      'findsTheDocumentsSaved',
      { jobId },
      { virtualUser: visitor },
    )
    const files = await scenario.when(
      'exports the PDFs',
      'exportsThePdfs',
      { jobId, resumeId, pdf },
      { virtualUser: assistant },
    )
    await scenario.then('the PDFs are right', 'pdfsHoldTheDocuments', {
      resume: files.resume,
      letter: files.letter,
    })
    const { runId } = await scenario.when(
      'prepares the application',
      'selectsTheJob',
      { jobId },
      { virtualUser: visitor },
    )
    await scenario.when(
      'reviews it',
      'reviewsTheApplication',
      { jobId, runId },
      { virtualUser: visitor },
    )
    await scenario.then(
      'it is reviewed',
      'seesTheApplicationReviewed',
      { jobId, runId },
      { virtualUser: visitor },
    )
    await scenario.then('nothing is left', 'hasNothingToDo', undefined, { virtualUser: assistant })
    await scenario.when('comments', 'commentsOnTheLetter', { jobId }, { virtualUser: visitor })
    await scenario.when('submits', 'marksItSubmitted', { jobId }, { virtualUser: visitor })
    await scenario.then(
      'it stays readable and locked',
      'readsWhatWasSubmitted',
      { jobId },
      { virtualUser: visitor },
    )

    const next = await scenario.when(
      'adds a similar job',
      'addsTheJob',
      { company: 'Quux Bakeries' },
      { virtualUser: assistant },
    )
    await scenario.when(
      'reads its requirements',
      'answersTasks',
      { tasks: ['read the similar requirements', 'check the résumé', 'compare the requirements'] },
      { virtualUser: assistant },
    )
    const again = await scenario.when(
      'asks for its résumé',
      'asksForADocument',
      { jobId: next.jobId, document: 'resume' },
      { virtualUser: visitor },
    )
    const { prompts } = await scenario.when(
      'tailors it',
      'answersTasks',
      { tasks: ['write the résumé', 'review the résumé'] },
      { virtualUser: assistant },
    )
    const asked = { jobId: next.jobId, document: 'resume' as const, runId: again.runId }
    await scenario.then('it waits', 'isAskedToApprove', asked, { virtualUser: visitor })
    await scenario.then(
      'their wording is used again',
      'seesTheirWording',
      { ...asked, prompts },
      { virtualUser: visitor },
    )
    const second = await scenario.when(
      'asks for its letter',
      'asksForADocument',
      { jobId: next.jobId, document: 'letter' },
      { virtualUser: visitor },
    )
    await scenario.when(
      'writes it',
      'answersTasks',
      { tasks: ['write the letter', 'review the letter'] },
      { virtualUser: assistant },
    )
    await scenario.then(
      'their sentence is used again',
      'seesTheirSentence',
      { jobId: next.jobId, document: 'letter', runId: second.runId },
      { virtualUser: visitor },
    )
    await scenario.then(
      'they correct what shows a requirement',
      'correctsTheResponses',
      { jobId: next.jobId, from: jobId },
      { virtualUser: visitor },
    )
    return { jobId }
  },
})
