import { onboarding } from './onboarding.js'
import { roleExamples } from './role-examples.js'
import type { Flow } from './runner.js'

/** Every flow, in the order they start. One on each line, so that branches merge easily. */
// oxfmt-ignore
export const flows: readonly Flow[] = [
  onboarding,
  roleExamples,
]
