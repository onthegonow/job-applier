import { wireScheduler } from '#pikku/scheduler'
import { checkListingsToday } from '../functions/app/listing-check.function.js'

// Each hour, so that a Mac that was asleep or signed out still gets the day's one run.
wireScheduler({ name: 'checkListingsToday', schedule: '40 * * * *', func: checkListingsToday })
