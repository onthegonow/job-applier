import { wireScheduler } from '#pikku/scheduler'
import { resendBugReports } from '../functions/app/bug-report.function.js'

wireScheduler({ name: 'resendBugReports', schedule: '20 * * * *', func: resendBugReports })
