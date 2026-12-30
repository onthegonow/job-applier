import { pikkuFeature } from '#pikku/scenarios'
import { bugReportScenario } from '../scenarios/bug-report.scenario.js'
import { discoveryScoringScenario } from '../scenarios/discovery-scoring.scenario.js'
import { formFillScenario } from '../scenarios/form-fill.scenario.js'
import { healthOutreachScenario } from '../scenarios/health-outreach.scenario.js'
import { interviewReplyScenario } from '../scenarios/interview-reply.scenario.js'
import { mailCheckScenario } from '../scenarios/mail-check.scenario.js'
import { mainThreadWakeScenario } from '../scenarios/main-thread-wake.scenario.js'
import { onboardingScenario } from '../scenarios/onboarding.scenario.js'
import { outreachScenario } from '../scenarios/outreach.scenario.js'
import { pluginVersionScenario } from '../scenarios/plugin-version.scenario.js'
import { roleExamplesScenario } from '../scenarios/role-examples.scenario.js'
import { tailoringScenario } from '../scenarios/tailoring.scenario.js'
import { transcriptReadingScenario } from '../scenarios/transcript-reading.scenario.js'
import { updateNoticeScenario } from '../scenarios/update-notice.scenario.js'

/**
 * Whole flows, from the first click to the end state. `bun run scenarios` runs them.
 *
 * They run in this order on one server, so each finds what those before it left. The mail check
 * closes the application that outreach is for, so it comes later. The scores come after every job,
 * and the main thread goes to ChatGPT at the very end. Each also runs alone.
 */
export const filledTrackerFeature = pikkuFeature({
  name: 'A tracker after weeks of use',
  description: 'What a person gets done with their assistant',
  tags: ['filled'],
  scenarios: [
    updateNoticeScenario,
    bugReportScenario,
    pluginVersionScenario,
    roleExamplesScenario,
    tailoringScenario,
    outreachScenario,
    healthOutreachScenario,
    interviewReplyScenario,
    mailCheckScenario,
    transcriptReadingScenario,
    formFillScenario,
    discoveryScoringScenario,
    mainThreadWakeScenario,
  ],
})

export const newTrackerFeature = pikkuFeature({
  name: 'An app nobody has set up',
  description: 'What a new person does first',
  tags: ['empty'],
  scenarios: [onboardingScenario],
})
