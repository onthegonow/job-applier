import { canWriteLetters, ensureResumeReady, jobRegion, soleRegion } from './drafts.js'
import { basename, join } from 'node:path'
import type { z } from 'zod'
import type { JobState } from './tracker.schemas.js'
import { letterSource, openLetterLocked, readDraft } from './letters.js'
import { assembleResume, buildResume, resumeFileStem, tailoringOf } from './resumes.js'
import {
  pathExists,
  readPrivate,
  realPath,
  applicationFolder,
  archivePath,
  digest,
  fingerprint,
  jobApplierPaths,
  latestVersion,
  loadJob,
  lockedApplication,
  readJson,
  selectRegion,
  within,
  writeJson,
  writePrivate,
  type Region,
} from './storage.js'

type Verification = { source: string; sha256: string }

type StoredReview = Verification & {
  id: string
  company: string
  position: string
  listing: string
  application: string | null
  region: Region
  archive: string
  archiveSha256?: string
  pdf: string
  letter_editor?: string
  letter_warning?: string
}

type Attempt = StoredReview & { started: string }
type Submission = Attempt & { confirmed: string; receipt: string }
type Target = { application?: string; pending?: Attempt; submitted?: Submission }

export type ApplicationReview = StoredReview & { resumeSha256: string; letterVersion?: string }

const invalidPacket = 'Packet changed, unavailable, or already attempted. Check before proceeding.'

export function validTarget(value: unknown): value is string {
  if (typeof value !== 'string') return false
  try {
    const url = new URL(value)
    return url.protocol === 'https:' && !!url.hostname && !url.username && !url.password
  } catch {
    return false
  }
}

function verifiedFile(path: string, root: string, hash: string): boolean {
  if (!pathExists(path) || !pathExists(root)) return false
  const resolved = realPath(path)
  return within(resolved, realPath(root)) && digest(readPrivate(resolved)) === hash
}

export async function buildRegionalResumes(
  region?: Region,
  paths = jobApplierPaths(),
): Promise<string[]> {
  const sole = soleRegion(paths.root)
  const regions: Region[] = region ? [region] : sole ? [sole === 'eu' ? 'EU' : 'US'] : ['EU', 'US']
  const result: string[] = []
  for (const chosen of regions) {
    const doc = assembleResume(chosen, {}, paths)
    const pdf = await buildResume(doc, paths.applier)
    writeJson(join(paths.applier, chosen + '.json'), {
      source: fingerprint(doc),
      sha256: digest(readPrivate(pdf)),
    })
    result.push(pdf)
  }
  return result
}

export async function prepareApplication(
  id: string,
  explicit?: Region,
  paths = jobApplierPaths(),
  allowLetter = false,
): Promise<ApplicationReview> {
  const folder = applicationFolder(id, paths)
  return lockedApplication(folder, async () => {
    const job = loadJob(id, paths)
    const version = latestVersion(job)
    const archiveSha256 = digest(readPrivate(archivePath(id, job, paths)))
    const target = readJson<Target>(join(folder, 'target.json'), {})
    if (target.submitted || target.pending)
      throw new Error('Check existing submission or unresolved attempt before retrying.')
    const region = selectRegion(job, explicit ?? (jobRegion(id, job, paths) || undefined))
    ensureResumeReady(paths.root, id, region)
    const doc = assembleResume(region, tailoringOf(id, paths), paths, id)
    const source = fingerprint(doc)
    const shared = join(paths.applier, resumeFileStem(doc) + '.pdf')
    const manifest = readJson<Partial<Verification>>(join(paths.applier, region + '.json'), {})
    const previous = readJson<Partial<StoredReview>>(join(folder, 'review.json'), {})

    let pdf: string
    if (
      manifest.source === source &&
      manifest.sha256 &&
      (!('release' in doc) || manifest.sha256 === doc.release.sha256) &&
      verifiedFile(shared, paths.applier, manifest.sha256)
    ) {
      pdf = shared
    } else if (
      previous.source === source &&
      previous.pdf &&
      basename(previous.pdf) === basename(shared) &&
      previous.sha256 &&
      verifiedFile(previous.pdf, paths.applier, previous.sha256)
    ) {
      pdf = previous.pdf
    } else {
      pdf = await buildResume(doc, join(paths.applier, id, source.slice(0, 12)))
    }
    const sha256 = digest(readPrivate(pdf))
    const record: StoredReview = {
      id,
      company: job.company,
      position: job.title,
      listing: job.url,
      application: target.application ?? null,
      region,
      archive: version.path,
      archiveSha256,
      pdf: realPath(pdf),
      sha256,
      source,
    }
    let letterVersion: string | undefined
    if (allowLetter && canWriteLetters(paths)) {
      const letter = openLetterLocked(id, { region }, paths)
      record.letter_editor = '/app/letters?jobId=' + id
      if (letter.stale || letter.region !== region) {
        record.letter_warning = 'Review cover letter sources and résumé region before export.'
      } else {
        letterVersion = letter.version
      }
    }
    writeJson(join(folder, 'review.json'), record)
    return { ...record, resumeSha256: sha256, letterVersion }
  })
}

function checkPacket(
  id: string,
  target: Target,
  expectedResumeSha256: string | undefined,
  paths: ReturnType<typeof jobApplierPaths>,
  allowMissingTarget = false,
): ApplicationReview {
  const folder = applicationFolder(id, paths)
  const record = readJson<StoredReview>(join(folder, 'review.json'))
  const job = loadJob(id, paths)
  const archive = archivePath(id, job, paths)
  ensureResumeReady(paths.root, id, record.region)
  const doc = assembleResume(record.region, tailoringOf(id, paths), paths, id)
  const missingTarget =
    allowMissingTarget && record.application === null && target.application === undefined
  const matchingTarget =
    validTarget(record.application) && record.application === target.application
  if (
    target.submitted ||
    target.pending ||
    record.id !== id ||
    (!matchingTarget && !missingTarget) ||
    job.company !== record.company ||
    job.title !== record.position ||
    job.url !== record.listing ||
    latestVersion(job).path !== record.archive ||
    (record.archiveSha256 && record.archiveSha256 !== digest(readPrivate(archive))) ||
    record.source !== fingerprint(doc) ||
    basename(record.pdf) !== resumeFileStem(doc) + '.pdf' ||
    !verifiedFile(record.pdf, paths.applier, record.sha256) ||
    (expectedResumeSha256 !== undefined && expectedResumeSha256 !== record.sha256)
  ) {
    throw new Error(invalidPacket)
  }
  return { ...record, resumeSha256: record.sha256 }
}

export async function checkApplication(
  id: string,
  expectedResumeSha256?: string,
  paths = jobApplierPaths(),
): Promise<ApplicationReview> {
  const folder = applicationFolder(id, paths)
  // Reading under the application lock gives the review and target one view.
  return lockedApplication(folder, () =>
    checkPacket(id, readJson<Target>(join(folder, 'target.json'), {}), expectedResumeSha256, paths),
  )
}

export async function reviewApplicationPacket(
  id: string,
  expectedResumeSha256: string,
  paths = jobApplierPaths(),
): Promise<ApplicationReview> {
  const folder = applicationFolder(id, paths)
  return lockedApplication(folder, () =>
    checkPacket(
      id,
      readJson<Target>(join(folder, 'target.json'), {}),
      expectedResumeSha256,
      paths,
      true,
    ),
  )
}

/** The letter that prepareApplication would put in this packet now. */
function letterFor(id: string, region: Region, paths: ReturnType<typeof jobApplierPaths>) {
  const { current, version } = readDraft(id, paths)
  return current?.region === region && current.source === letterSource(id, region, paths)
    ? version
    : undefined
}

/**
 * Whether a prepared packet still holds exactly the job's documents. One that cannot be checked does
 * not. `peek` takes no lock, so a list or a page that only shows it never waits for a PDF.
 */
export async function packetIsCurrent(
  packet: { jobId: string; resumeSha256: string; letterVersion?: string },
  letterAllowed: boolean,
  { region, peek = false }: { region?: Region; peek?: boolean } = {},
  paths = jobApplierPaths(),
) {
  const { jobId, resumeSha256 } = packet
  try {
    const target = join(applicationFolder(jobId, paths), 'target.json')
    const checked = peek
      ? checkPacket(jobId, readJson<Target>(target, {}), resumeSha256, paths, true)
      : await reviewApplicationPacket(jobId, resumeSha256, paths)
    const letter =
      letterAllowed && canWriteLetters(paths) ? letterFor(jobId, checked.region, paths) : undefined
    return (!region || region === checked.region) && letter === packet.letterVersion
  } catch {
    return false
  }
}

/**
 * Whether a document may be attached: `changed` when it is not what the person approved any more,
 * `unapproved` when they neither approved nor ticked it, `none` when there is no letter.
 */
export type DocumentState = 'ready' | 'changed' | 'unapproved' | 'none'
export type Documents = {
  resume: DocumentState
  letter: DocumentState
  approved?: z.infer<typeof JobState>['approved']
}
export function documentStates(
  id: string,
  { completed, approved }: Pick<z.infer<typeof JobState>, 'completed' | 'approved'>,
  paths = jobApplierPaths(),
): Documents {
  const { resumeSha256, letterVersion } = approved ?? {}
  const folder = applicationFolder(id, paths)
  const resumeIsCurrent = () => {
    try {
      checkPacket(id, readJson<Target>(join(folder, 'target.json'), {}), resumeSha256, paths, true)
      return true
    } catch {
      return false
    }
  }
  const letterIsCurrent = () => {
    try {
      const { region } = readJson<StoredReview>(join(folder, 'review.json'))
      return letterFor(id, region, paths) === letterVersion
    } catch {
      return false
    }
  }
  const stateOf = (ticked: boolean, isCurrent: () => boolean) =>
    !ticked ? 'unapproved' : isCurrent() ? 'ready' : 'changed'
  const written = readDraft(id, paths).current?.text.trim()
  return {
    resume: stateOf(completed.includes('resume'), () => !resumeSha256 || resumeIsCurrent()),
    letter: written
      ? stateOf(completed.includes('letter'), () => !letterVersion || letterIsCurrent())
      : 'none',
    approved,
  }
}

export async function readPreparedResume(
  id: string,
  expectedResumeSha256: string,
  paths = jobApplierPaths(),
) {
  const folder = applicationFolder(id, paths)
  return lockedApplication(folder, () => {
    const record = checkPacket(
      id,
      readJson<Target>(join(folder, 'target.json'), {}),
      expectedResumeSha256,
      paths,
      true,
    )
    const pdf = readPrivate(record.pdf)
    if (digest(pdf) !== record.sha256) throw new Error(invalidPacket)
    return { pdf, filename: basename(record.pdf) }
  })
}

export async function logApplicationAttempt(
  id: string,
  approvedHash: string,
  receipt?: string,
  paths = jobApplierPaths(),
): Promise<'pending' | 'submitted'> {
  if (!/^[\da-f]{64}$/.test(approvedHash)) throw new Error('Supply the reviewed PDF checksum.')
  const folder = applicationFolder(id, paths)
  return lockedApplication(folder, () => {
    const file = join(folder, 'target.json')
    const target = readJson<Target>(file)
    const now = new Date().toISOString()
    if (receipt === undefined) {
      const reviewed = checkPacket(id, target, approvedHash, paths)
      const data = readPrivate(reviewed.pdf)
      const copy = join(folder, approvedHash + '.pdf')
      if (digest(data) !== approvedHash)
        throw new Error('Revisit the approved CV before continuing.')
      if (!pathExists(copy)) writePrivate(copy, data)
      if (!verifiedFile(copy, folder, approvedHash))
        throw new Error('Unexpected content in private snapshot.')
      const { resumeSha256: _resumeSha256, letterVersion: _letterVersion, ...record } = reviewed
      target.pending = { ...record, pdf: realPath(copy), started: now }
      writeJson(file, target)
      return 'pending'
    }

    const pending = target.pending
    if (
      !receipt.trim() ||
      !pending ||
      target.submitted ||
      pending.sha256 !== approvedHash ||
      pending.application !== target.application ||
      !verifiedFile(pending.pdf, folder, approvedHash)
    ) {
      throw new Error('A matching pending attempt and a confirmed receipt are required.')
    }
    target.submitted = { ...pending, confirmed: now, receipt: receipt.trim() }
    delete target.pending
    writeJson(file, target)
    return 'submitted'
  })
}
