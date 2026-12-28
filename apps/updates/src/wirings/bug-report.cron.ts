import { wireScheduler } from '#pikku/scheduler'
import { mailKeptBugReports } from '../functions/bug-report.function.js'

wireScheduler({ name: 'mailKeptBugReports', schedule: '10 * * * *', func: mailKeptBugReports })
