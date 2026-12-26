import { wireScheduler } from '#pikku/scheduler'
import { startSavedRequests } from '../functions/workflow/codex.function.js'
wireScheduler({ name: 'startSavedRequests', schedule: '* * * * *', func: startSavedRequests })
