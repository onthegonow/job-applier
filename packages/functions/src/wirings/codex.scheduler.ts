import { wireScheduler } from '#pikku/scheduler'
import { recoverCodexTurns } from '../functions/workflow/codex.function.js'
wireScheduler({ name: 'recoverCodexTurns', schedule: '* * * * *', func: recoverCodexTurns })
