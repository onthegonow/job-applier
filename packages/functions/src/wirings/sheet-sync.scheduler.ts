import { wireScheduler } from '#pikku/scheduler'
import { resumeCatalogSync } from '../functions/workflow/sheet-sync.function.js'

wireScheduler({ name: 'resumeCatalogSync', schedule: '* * * * *', func: resumeCatalogSync })
