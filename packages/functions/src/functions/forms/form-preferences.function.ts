import { ConflictError } from '#pikku/error'
import { pikkuSessionlessFunc } from '#pikku/function'
import { answerPrivacyFields, jobsWithForms } from '../../job-applier/forms.js'
import { readPrivacyTerms, savePrivacyTerms } from '../../job-applier/privacy-terms.js'
import { editApplication } from '../../job-applier/submission.js'
import {
  AnswerFillInput,
  FormPreferences,
  FormPreferencesInput,
  PrivacyAnswers,
} from '../../schemas/forms/forms.schemas.js'

export const formPreferences = pikkuSessionlessFunc({
  mcp: true,
  description:
    'Read or change what the person decided once for every application form, as Settings does. `agreeToPrivacyTerms` is their yes to employers’ privacy and data storage terms: while it is true, a field that asks only for that is answered yes and approved, so never ask about it again. It never covers marketing, sharing with other companies, background checks, statements that answers are true, legal waivers, terms of employment or submitting. Leave it out to read. Set it to true only when the person said so themselves. False takes back the answers it gave in applications that are not submitted.',
  auth: false,
  input: FormPreferencesInput,
  output: FormPreferences,
  func: async ({ kysely, catalogSheets }, { agreeToPrivacyTerms: agree }, { rpc }) => {
    if (agree !== undefined) {
      await savePrivacyTerms(kysely, agree)
      // Forms that were read before. A new one is answered by its own run.
      for (const jobId of await jobsWithForms(catalogSheets))
        await rpc.invoke('answerPrivacyTerms', { jobId }).catch((error: unknown) => {
          // Submitted meanwhile or before, so it stays as it was sent.
          if (!(error instanceof ConflictError)) throw error
        })
    }
    return readPrivacyTerms(kysely)
  },
})

export const answerPrivacyTerms = pikkuSessionlessFunc({
  description:
    'Answer the privacy and data storage questions of a job’s forms as the person decided in Settings.',
  auth: false,
  input: AnswerFillInput,
  output: PrivacyAnswers,
  func: async ({ kysely, catalogSheets }, { jobId }) => {
    const { agreeToPrivacyTerms } = await readPrivacyTerms(kysely)
    return editApplication(kysely, jobId, () =>
      answerPrivacyFields(catalogSheets, jobId, agreeToPrivacyTerms),
    )
  },
})
