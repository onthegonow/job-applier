import { wireScheduler } from '#pikku/scheduler'
import { recoverOutreach } from '../functions/editor/outreach.function.js'
wireScheduler({
  name: 'recoverOutreach',
  schedule: '* * * * *',
  func: recoverOutreach,
})
