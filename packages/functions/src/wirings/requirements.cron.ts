import { wireScheduler } from '#pikku/scheduler'
import { recoverRequirements } from '../functions/workflow/requirements.function.js'

// It also runs at launch. The rest is for a job whose reading was cut off or never started.
wireScheduler({ name: 'recoverRequirements', schedule: '*/10 * * * *', func: recoverRequirements })
