import { wireScheduler } from '#pikku/scheduler'
import { goOnWithLostRuns } from '../functions/workflow/lost-runs.function.js'

wireScheduler({ name: 'goOnWithLostRuns', schedule: '* * * * *', func: goOnWithLostRuns })
