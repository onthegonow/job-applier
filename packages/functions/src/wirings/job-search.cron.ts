import { wireScheduler } from '#pikku/scheduler'
import { recoverJobSearch } from '../functions/app/job-search.function.js'

// It also runs at launch. This is for a search that was cut off while the app kept running.
wireScheduler({ name: 'recoverJobSearch', schedule: '*/10 * * * *', func: recoverJobSearch })
