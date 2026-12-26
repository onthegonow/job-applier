import { wireScheduler } from '#pikku/scheduler'
import { pollInbox, pollOutcomes } from '../functions/inbox/inbox.function.js'
wireScheduler({ name: 'pollInbox', schedule: '*/5 * * * *', func: pollInbox })

wireScheduler({ name: 'pollOutcomes', schedule: '*/5 * * * *', func: pollOutcomes })
