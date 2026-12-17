import { planSheetFromStdin } from '../functions/workflow/sheet-plan.function.js'
import { pikkuCLICommand, pikkuCLIRender, wireCLI } from '#pikku/cli'
import {
  buildResumeSnapshot,
  checkLocalApplication,
  checkLocalLetter,
  confirmLocalReceipt,
  inspectApplicationPreparation,
  recordLocalAttempt,
} from '../functions/applications/application-cli.functions.js'

import { captureLocalSubmissionFormFromStdin } from '../functions/forms/forms.function.js'

const render = pikkuCLIRender<unknown>((_, data) => {
  console.log(JSON.stringify(data, null, 2))
})

wireCLI({
  program: 'job-applier',
  description: 'Manage application documents and review receipts on this Mac.',
  render,
  commands: {
    'plan-sheet': pikkuCLICommand({
      func: planSheetFromStdin,
      description: 'Plan connector operations from live Sheet rows on standard input.',
    }),
    'capture-form': pikkuCLICommand({
      func: captureLocalSubmissionFormFromStdin,
      description: 'Capture a redacted form from standard input for a tracked job.',
      parameters: '<jobId>',
    }),
    build: pikkuCLICommand({
      func: buildResumeSnapshot,
      description: 'Build verified résumé copies.',
      options: {
        region: { description: 'Verified regional résumé to use', choices: ['EU', 'US'] },
      },
    }),
    prepare: pikkuCLICommand({
      func: inspectApplicationPreparation,
      description: 'Prepare a local application packet.',
      parameters: '<id>',
      options: {
        region: { description: 'Verified regional résumé to use', choices: ['EU', 'US'] },
      },
    }),
    check: pikkuCLICommand({
      func: checkLocalApplication,
      description: 'Verify the application packet.',
      parameters: '<id>',
    }),
    'check-letter': pikkuCLICommand({
      func: checkLocalLetter,
      description: 'Verify the exported cover letter.',
      parameters: '<id>',
    }),
    begin: pikkuCLICommand({
      func: recordLocalAttempt,
      description: 'Record a pending local application attempt.',
      parameters: '<id>',
      options: { approvedHash: { description: 'SHA-256 checksum of the approved résumé' } },
    }),
    confirm: pikkuCLICommand({
      func: confirmLocalReceipt,
      description: 'Confirm a pending attempt using the observed receipt from standard input.',
      parameters: '<id>',
      options: { approvedHash: { description: 'SHA-256 checksum of the approved résumé' } },
    }),
  },
})
