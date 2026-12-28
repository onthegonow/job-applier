import { interviewReply } from './interview-reply.js'
import { formFill } from './form-fill.js'
import { onboarding } from './onboarding.js'
import { outreach } from './outreach.js'
import { roleExamples } from './role-examples.js'
import type { Flow } from './runner.js'
import { tailoring } from './tailoring.js'
import { transcriptReading } from './transcript-reading.js'

/** Every flow, in the order they start. One on each line, so that branches merge easily. */
// oxfmt-ignore
export const flows: readonly Flow[] = [
  onboarding,
  roleExamples,
  tailoring,
  transcriptReading,
  interviewReply,
  formFill,
  outreach,
]
