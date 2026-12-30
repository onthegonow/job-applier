import { wireScheduler } from '#pikku/scheduler'
import { recoverClinicSearch } from '../functions/health-outreach/find-clinics.function.js'

// It also runs at launch. This is for a search that was cut off while the app kept running.
wireScheduler({ name: 'recoverClinicSearch', schedule: '*/10 * * * *', func: recoverClinicSearch })
