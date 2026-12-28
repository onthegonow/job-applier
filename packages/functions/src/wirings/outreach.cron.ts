import { wireScheduler } from '#pikku/scheduler'
import { monitorOutreach } from '../functions/editor/outreach.function.js'
wireScheduler({
  name: 'monitorOutreach',
  schedule: '*/5 * * * *',
  func: monitorOutreach,
})
