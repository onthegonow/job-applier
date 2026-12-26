import type { StepHandler } from '../providers/task-steps.js'

export const outreachSteps: StepHandler = {
  tools: [],
  answer: () => Promise.reject(new Error('unavailable')),
}
