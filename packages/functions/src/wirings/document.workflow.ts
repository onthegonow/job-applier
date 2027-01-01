import { pikkuWorkflowFunc } from '#pikku/workflow'
import { DocumentContext, Proposal } from '../job-applier/outline.schemas.js'

// The first step fixes the assistant for the whole run. The writer and the reviewer are separate
// tasks, so the reviewer never sees the writer's thread. A usage limit on either is waited out as
// `checkUsageLimit` says, then the same work is asked again under a new key.
export const generateReviewedDocument = pikkuWorkflowFunc({
  description: 'Generate and review résumé suggestions or a cover letter.',
  auth: false,
  input: DocumentContext,
  output: Proposal,
  func: async (_, data, { workflow }) => {
    const chosen = await workflow.do('Choose the assistant', 'pickTextProvider', {}, { retries: 0 })
    // Written from the requirements that the assistant read, never silently from the estimate.
    const reading = await workflow.do(
      'Ask for the requirements',
      'askForRequirements',
      { jobId: data.id },
      { retries: 2, retryDelay: '2s' },
    )
    let facts = data
    if (!reading.count) {
      if (reading.state === 'working') {
        await workflow.waitFor('Wait for the requirements', {
          check: 'readRequirementExtraction',
          input: { jobId: data.id },
          until: (r) => r.state !== 'working',
          every: '10s',
          timeout: '24h',
        })
      }
      facts = await workflow.do('Take in the requirements', 'takeInRequirements', data, {
        retries: 2,
        retryDelay: '2s',
      })
    }
    // Which earlier requirements are alike decides what approved wording is offered below. It is
    // asked now and waited for there, so that the coverage is judged meanwhile.
    let comparing = false
    try {
      const comparison = await workflow.do(
        'Ask which requirements are alike',
        'askForComparison',
        { jobId: data.id },
        { retries: 2, retryDelay: '2s' },
      )
      comparing = comparison.state === 'working'
    } catch {
      // The failed step says why.
    }
    // Judged by a task of its own before anyone writes, so nobody grades their own edits. Without an
    // answer the suggestions are written all the same, and the failed step stays in the run's history.
    if (facts.document === 'resume' && facts.requirements.length > 0 && !facts.estimated) {
      try {
        let coverage = await workflow.do('Look for the coverage', 'findResumeCoverage', facts, {
          retries: 2,
          retryDelay: '2s',
        })
        if (coverage.asked) {
          await workflow.waitFor('Wait for the coverage asked for before', {
            check: 'checkAskedCoverage',
            input: coverage.asked,
            until: (r) => r.over,
            every: '10s',
            timeout: '24h',
          })
          coverage = await workflow.do('Look for the coverage again', 'findResumeCoverage', facts, {
            retries: 2,
            retryDelay: '2s',
          })
        }
        if (coverage.findings) facts = { ...facts, assessment: coverage.findings }
        if (coverage.review) {
          const judge = { provider: chosen.provider, review: coverage.review }
          let judging = await workflow.do('Check the coverage', 'startResumeCoverage', judge, {
            retries: 10,
            retryDelay: '1s',
          })
          try {
            await workflow.do('Wait for the coverage', 'waitForTextTask', judging, {
              retries: 2,
              retryDelay: '2s',
              compensate: false,
            })
            const judgeLimit = await workflow.do(
              'Check the coverage for a limit',
              'checkUsageLimit',
              judging,
              {
                retries: 2,
                retryDelay: '2s',
              },
            )
            let judgeLimited = judgeLimit.limited
            let judgeWait = judgeLimit.wait
            for (const again of judgeLimit.rounds) {
              if (judgeLimited) {
                await workflow.sleep(`Wait out the usage limit on the coverage ${again}`, judgeWait)
                judging = await workflow.do(
                  `Check the coverage again ${again}`,
                  'startResumeCoverage',
                  judge,
                  {
                    retries: 10,
                    retryDelay: '1s',
                  },
                )
                await workflow.do(
                  `Wait for the coverage again ${again}`,
                  'waitForTextTask',
                  judging,
                  {
                    retries: 2,
                    retryDelay: '2s',
                    compensate: false,
                  },
                )
                const judgeNext = await workflow.do(
                  `Check the coverage for a limit again ${again}`,
                  'checkUsageLimit',
                  judging,
                  {
                    retries: 2,
                    retryDelay: '2s',
                  },
                )
                judgeLimited = judgeNext.limited
                judgeWait = judgeNext.wait
              }
            }
            const judged = await workflow.do(
              'Save the coverage',
              'saveResumeCoverage',
              { review: coverage.review, seen: coverage.seen, task: judging },
              { retries: 1, retryDelay: '1s' },
            )
            facts = { ...facts, assessment: judged.findings }
            await workflow.do('Clear the coverage task', 'clearTextTask', judging, {
              retries: 2,
              retryDelay: '5s',
            })
          } catch {
            await workflow.do('Settle the failed coverage', 'clearTextTask', judging, {
              retries: 2,
              retryDelay: '5s',
            })
          }
        }
      } catch {
        // The failed step says why.
      }
    }
    // Without an answer only the lines for exactly the same requirements are offered.
    if (comparing) {
      try {
        await workflow.waitFor('Wait for the comparison', {
          check: 'readRequirementComparison',
          input: { jobId: data.id },
          until: (r) => r.state !== 'working',
          every: '10s',
          timeout: '24h',
        })
      } catch {
        // The failed step says why.
      }
    }
    // What the person approved elsewhere goes before anything new. Both turns see the same list.
    try {
      const approved = await workflow.do('Look for approved lines', 'findApprovedLines', facts, {
        retries: 2,
        retryDelay: '2s',
      })
      if (approved.lines.length > 0)
        facts = {
          ...facts,
          approvedLines: approved.lines,
          ...(approved.left > 0 && { approvedLinesLeft: approved.left }),
        }
    } catch {
      // The failed step says why. The document is written without them.
    }
    // A hand-made résumé that runs over its page cannot be exported, so the writer knows the room.
    if (facts.maxPages) {
      try {
        const page = await workflow.do('Measure the page', 'measureResumePage', facts, {
          retries: 2,
          retryDelay: '2s',
        })
        facts = { ...facts, page }
      } catch {
        // The failed step says why. The writer is told the limit without the measurement.
      }
    }
    const write = { provider: chosen.provider, data: facts }
    let drafting = await workflow.do('Generate', 'startDocumentDraft', write, {
      retries: 10,
      retryDelay: '1s',
    })
    try {
      await workflow.do('Wait for the draft', 'waitForTextTask', drafting, {
        retries: 2,
        retryDelay: '2s',
        compensate: false,
      })
      const draftLimit = await workflow.do(
        'Check the draft for a limit',
        'checkUsageLimit',
        drafting,
        {
          retries: 2,
          retryDelay: '2s',
        },
      )
      let draftLimited = draftLimit.limited
      let draftWait = draftLimit.wait
      for (const again of draftLimit.rounds) {
        if (draftLimited) {
          await workflow.sleep(`Wait out the usage limit on the draft ${again}`, draftWait)
          drafting = await workflow.do(`Generate again ${again}`, 'startDocumentDraft', write, {
            retries: 10,
            retryDelay: '1s',
          })
          await workflow.do(`Wait for the draft again ${again}`, 'waitForTextTask', drafting, {
            retries: 2,
            retryDelay: '2s',
            compensate: false,
          })
          const draftNext = await workflow.do(
            `Check the draft for a limit again ${again}`,
            'checkUsageLimit',
            drafting,
            {
              retries: 2,
              retryDelay: '2s',
            },
          )
          draftLimited = draftNext.limited
          draftWait = draftNext.wait
        }
      }
      // When it cannot tell where an approved line fits, the writer asks once for the résumé that the
      // line stood in, in place of a draft. Otherwise this step finds the draft and asks nobody.
      if (facts.document === 'resume' && facts.approvedLines) {
        const wanted = await workflow.do(
          'See whether the draft needs an earlier résumé',
          'lookUpResumes',
          { data: facts, task: drafting },
          { retries: 1, retryDelay: '1s' },
        )
        if (wanted.asked) {
          facts = { ...facts, lookedUp: wanted.resumes }
          await workflow.do('Clear the draft that asks for a résumé', 'clearTextTask', drafting, {
            retries: 2,
            retryDelay: '5s',
          })
          const rewrite = { provider: chosen.provider, data: facts }
          drafting = await workflow.do(
            'Generate with the earlier résumé',
            'startDocumentDraft',
            rewrite,
            { retries: 10, retryDelay: '1s' },
          )
          await workflow.do('Wait for the full draft', 'waitForTextTask', drafting, {
            retries: 2,
            retryDelay: '2s',
            compensate: false,
          })
          const fullLimit = await workflow.do(
            'Check the full draft for a limit',
            'checkUsageLimit',
            drafting,
            { retries: 2, retryDelay: '2s' },
          )
          let fullLimited = fullLimit.limited
          let fullWait = fullLimit.wait
          for (const again of fullLimit.rounds) {
            if (fullLimited) {
              await workflow.sleep(`Wait out the usage limit on the full draft ${again}`, fullWait)
              drafting = await workflow.do(
                `Generate with the earlier résumé again ${again}`,
                'startDocumentDraft',
                rewrite,
                { retries: 10, retryDelay: '1s' },
              )
              await workflow.do(
                `Wait for the full draft again ${again}`,
                'waitForTextTask',
                drafting,
                { retries: 2, retryDelay: '2s', compensate: false },
              )
              const fullNext = await workflow.do(
                `Check the full draft for a limit again ${again}`,
                'checkUsageLimit',
                drafting,
                { retries: 2, retryDelay: '2s' },
              )
              fullLimited = fullNext.limited
              fullWait = fullNext.wait
            }
          }
        }
      }
      let draft = await workflow.do(
        'Check the draft',
        'saveDocumentDraft',
        { data: facts, task: drafting },
        { retries: 1, retryDelay: '1s' },
      )
      await workflow.do('Clear the draft task', 'clearTextTask', drafting, {
        retries: 2,
        retryDelay: '5s',
      })
      // The review shortens what is too long with all the suggestions accepted.
      if (facts.page) {
        try {
          const draftPage = await workflow.do(
            'Measure the draft',
            'measureDraftPage',
            { data: facts, changes: draft.changes },
            { retries: 2, retryDelay: '2s' },
          )
          draft = { ...draft, draftPage }
        } catch {
          // The failed step says why.
        }
      }
      const amend = { provider: chosen.provider, data: draft }
      let reviewing = await workflow.do('Review and amend', 'startDocumentReview', amend, {
        retries: 10,
        retryDelay: '1s',
      })
      try {
        await workflow.do('Wait for the review', 'waitForTextTask', reviewing, {
          retries: 2,
          retryDelay: '2s',
          compensate: false,
        })
        const reviewLimit = await workflow.do(
          'Check the review for a limit',
          'checkUsageLimit',
          reviewing,
          {
            retries: 2,
            retryDelay: '2s',
          },
        )
        let reviewLimited = reviewLimit.limited
        let reviewWait = reviewLimit.wait
        for (const again of reviewLimit.rounds) {
          if (reviewLimited) {
            await workflow.sleep(`Wait out the usage limit on the review ${again}`, reviewWait)
            reviewing = await workflow.do(`Review again ${again}`, 'startDocumentReview', amend, {
              retries: 10,
              retryDelay: '1s',
            })
            await workflow.do(`Wait for the review again ${again}`, 'waitForTextTask', reviewing, {
              retries: 2,
              retryDelay: '2s',
              compensate: false,
            })
            const reviewNext = await workflow.do(
              `Check the review for a limit again ${again}`,
              'checkUsageLimit',
              reviewing,
              {
                retries: 2,
                retryDelay: '2s',
              },
            )
            reviewLimited = reviewNext.limited
            reviewWait = reviewNext.wait
          }
        }
        let result = await workflow.do(
          'Check the review',
          'saveDocumentReview',
          { data: draft, task: reviewing },
          { retries: 1, retryDelay: '1s' },
        )
        await workflow.do('Clear the review task', 'clearTextTask', reviewing, {
          retries: 2,
          retryDelay: '5s',
        })
        if (facts.page) {
          try {
            result = await workflow.do(
              'Measure the result',
              'notePageLimit',
              { data: draft, result },
              { retries: 2, retryDelay: '2s' },
            )
          } catch {
            // The failed step says why.
          }
        }
        if (data.document === 'letter') {
          await workflow.do(
            'Put the letter in the editor',
            'placeReviewedLetter',
            { data: draft, result },
            { retries: 2, retryDelay: '2s' },
          )
        }
        return result
      } catch (error) {
        await workflow.do('Settle the failed review', 'clearTextTask', reviewing, {
          retries: 2,
          retryDelay: '5s',
        })
        throw new Error((error as Error).message)
      }
    } catch (error) {
      await workflow.do('Settle the failed draft', 'clearTextTask', drafting, {
        retries: 2,
        retryDelay: '5s',
      })
      throw new Error((error as Error).message)
    }
  },
})
