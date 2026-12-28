import { wireScheduler } from '#pikku/scheduler'
import { wakeWaitingThread } from '../functions/providers/wake-thread.function.js'

wireScheduler({ name: 'wakeWaitingThread', schedule: '* * * * *', func: wakeWaitingThread })
