// What happened before the scenarios, beyond the filled tracker. It is written before the server
// starts: the app has its database to itself, and a second writer would break its own writes.
import { recordMessage, saveSorted } from '../../../../src/learning/approved-messages.js'
import { saveMail } from '../../../../src/mail/mail-store.js'
import { jobIds } from '../areas/applications.js'
import { seedSavedAnswers } from '../areas/forms.js'
import { mailbox, mailItem } from '../areas/mail.js'
import { earlier, earlierSorted } from '../areas/outreach.js'
import { openDatabase } from '../synthetic.js'

const hour = 3_600_000
/** The mailbox with the interview request. The mail check reads the other one. */
export const requestMailbox = 'interviews@example.org'
export const interviewRequest = mailItem('interview-request', {
  ...{ state: 'filed', jobId: jobIds.applied, movesForward: 'yes', sentAt: Date.now() - hour },
})

export async function seedTracker(file: string, root: string) {
  const db = openDatabase(file)
  try {
    await seedSavedAnswers(db, root)
    await saveMail(db, requestMailbox, [interviewRequest])
    await recordMessage(db, earlier)
    await saveSorted(db, earlierSorted)
    const lastCheck = Date.now() - 30 * hour
    await db
      .updateTable('jobApplierInbox')
      .set({ cursorMs: lastCheck, lastAttempt: lastCheck })
      .where('mailbox', '=', mailbox)
      .executeTakeFirstOrThrow()
  } finally {
    await db.destroy()
  }
}
