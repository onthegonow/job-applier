import { NotFoundError, ServiceUnavailableError } from '#pikku/error'
import { pikkuSessionlessFunc } from '#pikku/function'
import { newerVersion } from '../../../../release/version.ts'
import { BUCKET, LINK_SECONDS, OPEN, offered } from '../offers.js'
import { CheckUpdateInput, CheckUpdateOutput, HealthOutput, NoInput } from '../updates.schemas.js'

export const health = pikkuSessionlessFunc({
  description: 'Say that the server runs and can read its database.',
  auth: false,
  readonly: true,
  input: NoInput,
  output: HealthOutput,
  func: async ({ kysely }) => {
    await kysely.selectFrom('channel').select('name').limit(1).execute()
    return { ok: true as const }
  },
})

export const checkUpdate = pikkuSessionlessFunc({
  description: 'Give an installed copy the newer version, with a download link.',
  auth: false,
  readonly: true,
  input: CheckUpdateInput,
  output: CheckUpdateOutput,
  func: async ({ kysely, content, variables }, { target, arch, current }, { http }) => {
    const version = await offered(kysely, OPEN)
    // There is a Mac build for Apple silicon and nothing else.
    const nothing = target !== 'darwin' || arch !== 'aarch64' || !version
    if (nothing || !newerVersion(version, current)) {
      http?.response?.status(204)
      return undefined
    }
    const release = await kysely
      .selectFrom('release')
      .select(['notes', 'date', 'signature', 'archiveKey'])
      .where('version', '=', version)
      .executeTakeFirstOrThrow(() => new ServiceUnavailableError())
    const link = await content.getDownloadURL({
      bucket: BUCKET,
      key: release.archiveKey,
      expiresInSeconds: LINK_SECONDS,
    })
    // The app only downloads from the address it asked, and follows no redirect.
    const url = new URL(link, await variables.get('UPDATES_ORIGIN')).toString()
    return {
      version,
      notes: release.notes,
      pub_date: release.date,
      url,
      signature: release.signature,
    }
  },
})

export const download = pikkuSessionlessFunc({
  description: 'Send a browser to the disk image of the newest version.',
  auth: false,
  readonly: true,
  input: NoInput,
  func: async ({ kysely, content }, _input, { http }) => {
    const version = await offered(kysely, OPEN)
    if (!version) throw new NotFoundError('There is no release yet.')
    const { imageKey } = await kysely
      .selectFrom('release')
      .select('imageKey')
      .where('version', '=', version)
      .executeTakeFirstOrThrow(() => new NotFoundError('There is no release yet.'))
    // Long enough to start the download.
    const link = await content.getDownloadURL({
      bucket: BUCKET,
      key: imageKey,
      expiresInSeconds: 300,
    })
    http?.response?.redirect(link)
  },
})
