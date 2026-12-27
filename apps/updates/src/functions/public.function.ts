import { NotFoundError, ServiceUnavailableError, UnauthorizedError } from '#pikku/error'
import { pikkuFunc, pikkuSessionlessFunc } from '#pikku/function'
import { newerVersion } from '../../../../release/version.ts'
import { BUCKET, LINK_SECONDS, offered } from '../offers.js'
import { invited, isInvited } from '../updates.security.js'
import {
  CheckUpdateInput,
  CheckUpdateOutput,
  HealthOutput,
  InstallLinkInput,
  NoInput,
} from '../updates.schemas.js'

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

export const checkInvite = pikkuFunc({
  description: 'Tell the app that its invite code works. Tauri reports a refusal as “no update”.',
  readonly: true,
  input: NoInput,
  permissions: { invited: isInvited },
  func: async (_services, _input, { http }) => {
    http?.response?.status(204)
  },
})

export const checkUpdate = pikkuFunc({
  description:
    'Give an invited copy the newer version its invite offers, with a private download link.',
  readonly: true,
  input: CheckUpdateInput,
  output: CheckUpdateOutput,
  permissions: { invited: isInvited },
  func: async ({ kysely, content, variables }, { target, arch, current }, { session, http }) => {
    const version = session.channel ? await offered(kysely, session.channel) : null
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

export const installLink = pikkuSessionlessFunc({
  description:
    'Send a person’s own link, opened in a browser, to the disk image their invite offers.',
  auth: false,
  readonly: true,
  input: InstallLinkInput,
  func: async ({ kysely, content }, { code }, { http }) => {
    const invite = await invited(kysely, code)
    if (!invite?.channel) throw new UnauthorizedError('This invite no longer works.')
    const version = await offered(kysely, invite.channel)
    if (!version) throw new NotFoundError('There is no release yet.')
    const { imageKey } = await kysely
      .selectFrom('release')
      .select('imageKey')
      .where('version', '=', version)
      .executeTakeFirstOrThrow(() => new NotFoundError('There is no release yet.'))
    // Long enough to start the download, and useless to anyone who finds it later.
    const link = await content.getDownloadURL({
      bucket: BUCKET,
      key: imageKey,
      expiresInSeconds: 300,
    })
    http?.response?.redirect(link)
  },
})
