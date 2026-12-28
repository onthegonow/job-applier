import { bugReport } from './bug-report.js'
import { formFill } from './form-fill.js'
import { interviewReply } from './interview-reply.js'
import { mainThreadWake } from './main-thread-wake.js'
import { discoveryScoring } from './discovery-scoring.js'
import { mailCheck } from './mail-check.js'
import { onboarding } from './onboarding.js'
import { outreach } from './outreach.js'
import { pluginVersion } from './plugin-version.js'
import { roleExamples } from './role-examples.js'
import type { Flow } from './runner.js'
import { tailoring } from './tailoring.js'
import { transcriptReading } from './transcript-reading.js'
import { updateNotice } from './update-notice.js'

/** Every flow, in the order they start. One on each line, so that branches merge easily. */
// oxfmt-ignore
export const flows: readonly Flow[] = [
  discoveryScoring,
  mailCheck,
  onboarding,
  roleExamples,
  tailoring,
  transcriptReading,
  interviewReply,
  formFill,
  outreach,
  mainThreadWake,
  pluginVersion,
  bugReport,
  updateNotice,
]
