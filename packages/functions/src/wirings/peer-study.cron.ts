import { wireScheduler } from '#pikku/scheduler'
import { recoverPeerStudies } from '../functions/app/peer-study.function.js'

wireScheduler({ name: 'recoverPeerStudies', schedule: '* * * * *', func: recoverPeerStudies })
