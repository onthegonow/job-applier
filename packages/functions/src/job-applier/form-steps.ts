import type { StepHandler } from '../providers/task-steps.js'

export const formSteps: StepHandler = {
  tools: [],
  answer: () => Promise.reject(new Error('unavailable')),
}
