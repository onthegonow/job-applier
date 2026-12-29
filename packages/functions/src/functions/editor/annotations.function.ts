import { join } from 'node:path'
import { pikkuSessionlessFunc } from '#pikku/function'
import { AnnotationInput, AnnotationResult } from '../../job-applier/annotations.schemas.js'
import {
  digest,
  jobApplierPaths,
  lockedApplication,
  readJson,
  writeJson,
} from '../../job-applier/storage.js'
import { editApplication } from '../../job-applier/submission.js'

export const documentAnnotations = pikkuSessionlessFunc({
  description: 'Store local review markup separately from accepted application documents.',
  auth: false,
  input: AnnotationInput,
  output: AnnotationResult,
  func: async ({ kysely }, { jobId, fork, region, document, run, save }) => {
    const folder = join(
      jobApplierPaths().local,
      'document-reviews',
      jobId ?? (fork ? 'fork-' + fork : 'main'),
      region,
      document,
    )
    const file = join(folder, digest(run) + '.json')
    const read = () => {
      const snapshot = readJson<string>(file, '')
      return { version: digest(snapshot), snapshot, conflict: false }
    }
    if (!save) return read()
    return editApplication(kysely, jobId, () =>
      lockedApplication(folder, () => {
        const prior = read()
        if (save.snapshot === prior.snapshot) return prior
        if (save.version !== prior.version) return { ...prior, conflict: true }
        writeJson(file, save.snapshot)
        return read()
      }),
    )
  },
})
