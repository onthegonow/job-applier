import type { z } from 'zod'
import type { ActionKind } from './action-items.schemas.js'

/** What the app's `action__` messages say, for the main agent. A test keeps both the same. */
export const words: Record<z.infer<typeof ActionKind>, string> = {
  sendUncertain: 'A LinkedIn message may or may not have gone out. Check delivery on LinkedIn.',
  fillInterrupted: 'A form fill stopped part-way. Check the application before retrying.',
  documentChanged:
    'The résumé or cover letter changed after you approved it, so it was not attached. Approve the application again, then fill the form again.',
  documentUnapproved:
    'The résumé or cover letter is not approved, so it was not attached. Approve the application, then fill the form again.',
  humanCheck:
    'The form is filled in. Only its human check is left: do it in the form’s browser tab, then go on.',
  checkInBrowser:
    'A form in your own browser needs you to sign in or to do a human check. Do it in that open tab, then choose Go on.',
  openBrowser:
    'A form waits for your own browser, such as Brave. Open it, check that your assistant’s extension is connected, then choose Go on.',
  approval: 'A prepared application waits for your yes or no. Tell the main chat.',
  approvalOutdated: 'A prepared application is out of date. Ask the main chat to prepare it again.',
  submit: 'Form complete. Review and submit.',
  nextPage: 'Page complete. Click Next in the browser, then capture the next page.',
  answers: 'Required questions without an approved answer: {count}',
  formClosed: 'The application page says that this job takes no more applications.',
  browserBlocked: 'Browser work stopped and needs you.',
  downloadBlocked: 'The posting could not be downloaded. Unstar and star it to retry.',
  reviewBlocked: 'A document review stopped. Reanalyze to retry.',
  outreachDraft: 'A message draft is ready for your approval.',
  outreachBlocked: 'A send was stopped before it began. Check the profile again.',
  outreachReply: 'A contact replied on LinkedIn.',
  interviewReply: 'An interview was requested. Review the proposed times and the reply.',
  interviewReplyUncertain:
    'A reply to an interview request may or may not have gone out. Check your sent mail.',
  interviewPrep: 'Interview scheduled. Read your prep.',
  resumeReview: 'Your main résumé has been read. Check it before Job Applier uses it.',
  resumeDraft: 'Résumé suggestions are ready for your review.',
  letterDraft: 'Cover letter suggestions are ready for your review.',
  offer: 'An email brings an offer. Read it, then update the status.',
  mail: 'An email needs matching to an application.',
  letterPdf: 'The cover letter PDF failed. Save the letter to retry.',
  assistantInstall: 'Install an assistant app so agent work can run.',
  assistantChoose: 'Choose the assistant that does the work.',
  assistantCheck: 'The assistant has not been checked yet.',
  assistantFix: 'The assistant cannot work. Fix it in the assistant app, then check again.',
  assistantThread: 'Choose the assistant’s main thread.',
  browserTools: 'The assistant could not use the browser. Connect its browser extension.',
  mailTools: 'The assistant could not read mail. Connect Gmail in the assistant.',
  browserSignIn:
    'Job Applier’s browser is signed out of LinkedIn, so your own browser does that work. Sign in to switch back.',
  browserCheck: 'LinkedIn asks for a check in Job Applier’s browser. That work stopped.',
  browserStart: 'Job Applier’s browser does not start, so your own browser does its work.',
  browserNone: 'Neither browser can use LinkedIn now, so that work waits. Sign in to continue.',
  mailCheck: 'The email check did not finish. Check the Gmail connection and account, then retry.',
  firstSearch: 'Setup is done. Ask your assistant to run your first job search.',
  connectMail: 'Connect your mail to track replies to your applications.',
  jobSearch: 'The search for jobs needs you.',
  peersReady: 'Your LinkedIn analysis is ready. Look at the examples and recommendations.',
  peersBlocked: 'LinkedIn Profile Optimizer stopped and needs you.',
  rulesReady: 'New rules to look at: {count}. None is used until you switch it on.',
  jobsFound: 'The search for jobs is finished. New jobs: {count}',
  clinicSearch: 'The search for clinics needs you.',
  clinicsFound: 'The search for clinics is finished. New clinics: {count}',
  resumeUnread: 'Your main résumé could not be read. Read it again, or choose another file.',
  resumeQuestions: 'Questions that could improve the résumé: {count}',
  resumeFailed: 'The résumé could not be written. Generate it again.',
  letterFailed: 'The cover letter could not be written. Generate it again.',
  prepareFailed: 'The application could not be prepared. Ask the main chat to try again.',
  interviewReplyFailed: 'The reply to an interview request was not sent. Answer it from your mail.',
  resumeNext: 'The posting is saved. Next is the résumé.',
  letterNext: 'The application needs a cover letter, and none is written yet.',
  prepareNext: 'The documents are ready. Ask the main chat to prepare the application.',
  formNext: 'The application form has not been read yet.',
  fillNext: 'The form has all its answers. Next is filling it in.',
  outreachNext: 'You applied. Next is finding people to write to.',
  applicationDone: 'All four steps of this application are done.',
}
export const sentence = ({ kind, count = 0 }: { kind: keyof typeof words; count?: number }) =>
  words[kind].replace('{count}', String(count))
