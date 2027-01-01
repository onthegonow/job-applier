import { dirname } from 'node:path'
import { pikkuSessionlessFunc } from '#pikku/function'
import { AnnotationInput, AnnotationResult } from '../../job-applier/annotations.schemas.js'
import { digest, lockedApplication, readJson, writeJson } from '../../job-applier/storage.js'
import { lastMarkup, markupFile, recordComments } from '../../submissions/comments.js'
import { editApplication } from '../../job-applier/submission.js'

export const documentAnnotations = pikkuSessionlessFunc({
  description: 'Store local review markup separately from accepted application documents.',
  auth: false,
  input: AnnotationInput,
  output: AnnotationResult,
  func: async ({ kysely }, { jobId, fork, region, document, run, save }) => {
    const owner = jobId ?? (fork ? 'fork-' + fork : 'main')
    const file = markupFile({ document, region }, owner, run)
    const read = () => {
      const snapshot = readJson<string>(file, '')
      return { version: digest(snapshot), snapshot, conflict: false }
    }
    if (!save) {
      const now = read()
      if (now.snapshot || document !== 'resume') return now
      return { ...now, earlier: lastMarkup(dirname(file)) }
    }
    return editApplication(kysely, jobId, () =>
      lockedApplication(dirname(file), async () => {
        const prior = read()
        const same = save.snapshot === prior.snapshot
        if (!same && save.version !== prior.version) return { ...prior, conflict: true }
        // Before the markup, so that a save that is sent again completes the record.
        if (jobId && save.entries && region !== 'eu-enterprise')
          await recordComments(kysely, { jobId, document, region, run }, save.entries)
        if (same) return prior
        writeJson(file, save.snapshot)
        return read()
      }),
    )
  },
})
