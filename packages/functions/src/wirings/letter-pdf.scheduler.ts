import { wireScheduler } from '#pikku/scheduler'
import { recoverLetterPdfs } from '../functions/workflow/letter-pdf.function.js'
wireScheduler({ name: 'recoverLetterPdfs', schedule: '* * * * *', func: recoverLetterPdfs })
