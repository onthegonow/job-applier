import { pikkuCLICommand, pikkuCLIRender, wireCLI } from '#pikku/cli'
import {
  buildResumeSnapshot,
  checkLocalApplication,
  checkLocalLetter,
  confirmLocalReceipt,
  inspectApplicationPreparation,
  recordLocalAttempt,
} from '../functions/applications/application-cli.functions.js'

import { recoverResumeDecisions } from '../functions/editor/learning.function.js'
import { setUpInTerminal } from '../functions/providers/provider.function.js'
import { captureLocalSubmissionFormFromStdin } from '../functions/forms/forms.function.js'

const render = pikkuCLIRender<unknown>((_, data) => {
  console.log(JSON.stringify(data, null, 2))
})

wireCLI({
  program: 'job-applier',
  description: 'Manage application documents and review receipts on this Mac.',
  render,
  commands: {
    setup: pikkuCLICommand({
      func: setUpInTerminal,
      description: 'Return the next setup question from the running app, or answer it.',
      options: {
        answer: { description: 'The user’s answer to the current question' },
        thread: { description: 'The ID of the thread that becomes the main one' },
        automation: { description: 'The ID of that thread’s verified heartbeat' },
        json: { description: 'Print JSON, which is the only format' },
      },
    }),
    'capture-form': pikkuCLICommand({
      func: captureLocalSubmissionFormFromStdin,
      description: 'Capture a redacted form from standard input for a tracked job.',
      parameters: '<jobId>',
    }),
    'recover-decisions': pikkuCLICommand({
      func: recoverResumeDecisions,
      description: 'Count past résumé decisions that can be recovered. Writes nothing by default.',
      options: { write: { description: 'Store what was counted', default: false } },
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
