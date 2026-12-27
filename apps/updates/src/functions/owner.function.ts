import { createHash } from 'node:crypto'
import { ConflictError, NotFoundError, UnprocessableContentError } from '#pikku/error'
import { pikkuFunc } from '#pikku/function'
import { newerVersion } from '../../../../release/version.ts'
import { BUCKET, fileKey, isOffered, offered } from '../offers.js'
import { isOwner } from '../updates.security.js'
import {
  ChannelInput,
  ChannelOutput,
  InviteInput,
  MoveChannelInput,
  ReleaseInput,
  ReleaseOutput,
  UploadInput,
  UploadOutput,
} from '../updates.schemas.js'

export const getChannel = pikkuFunc({
  description: 'Give the version a channel offers now.',
  readonly: true,
  input: ChannelInput,
  output: ChannelOutput,
  permissions: { owner: isOwner },
  func: async ({ kysely }, { channel }) => {
    const version = await offered(kysely, channel)
    if (!version) throw new NotFoundError()
    return { version }
  },
})

export const getRelease = pikkuFunc({
  description: 'Give the details of a stored version, offered or not.',
  readonly: true,
  input: ReleaseInput,
  output: ReleaseOutput,
  permissions: { owner: isOwner },
  func: async ({ kysely }, { version }) =>
    kysely
      .selectFrom('release')
      .select(['version', 'notes', 'date', 'signature', 'sha256', 'commit'])
      .where('version', '=', version)
      .executeTakeFirstOrThrow(() => new NotFoundError()),
})

export const requestReleaseUpload = pikkuFunc({
  description: 'Give the owner a short-lived address to send one file of a version to.',
  input: UploadInput,
  output: UploadOutput,
  permissions: { owner: isOwner },
  func: async ({ kysely, content, variables }, { version, file }) => {
    // What people may already have downloaded is never replaced.
    if (await isOffered(kysely, version))
      throw new ConflictError(`${version} is already released. Raise the version.`)
    const upload = await content.getUploadURL({
      bucket: BUCKET,
      fileKey: fileKey(version, file),
      contentType: file === 'archive' ? 'application/gzip' : 'application/x-apple-diskimage',
    })
    return {
      uploadUrl: new URL(upload.uploadUrl, await variables.get('UPDATES_ORIGIN')).toString(),
      uploadMethod: upload.uploadMethod ?? 'PUT',
    }
  },
})

export const saveRelease = pikkuFunc({
  description:
    'Record a version whose two files have arrived. It is offered to nobody until a channel moves to it.',
  input: ReleaseOutput,
  permissions: { owner: isOwner },
  func: async ({ kysely, content }, release) => {
    const { version } = release
    const keys = { archiveKey: fileKey(version, 'archive'), imageKey: fileKey(version, 'image') }
    const stored = await content.listFilesByPrefix(BUCKET, `${version}/`)
    if (!stored.includes(keys.archiveKey) || !stored.includes(keys.imageKey))
      throw new UnprocessableContentError(`Upload both files of ${version} first.`)
    // The archive here must be the one the owner signed.
    const hash = createHash('sha256')
    for await (const part of await content.readFile({ bucket: BUCKET, key: keys.archiveKey }))
      hash.update(part as Uint8Array)
    if (hash.digest('hex') !== release.sha256)
      throw new UnprocessableContentError(`The archive of ${version} did not arrive whole.`)

    await kysely.transaction().execute(async (trx) => {
      if (await isOffered(trx, version))
        throw new ConflictError(`${version} is already released. Raise the version.`)
      const before = await trx
        .selectFrom('release')
        .select('commit')
        .where('version', '=', version)
        .executeTakeFirst()
      if (before && before.commit !== release.commit)
        throw new ConflictError(`${version} was already uploaded from another commit.`)
      const row = { ...release, ...keys, createdAt: new Date().toISOString() }
      await trx
        .insertInto('release')
        .values(row)
        .onConflict((conflict) => conflict.column('version').doUpdateSet(row))
        .execute()
    })
  },
})

export const moveChannel = pikkuFunc({
  description:
    'Offer a stored version on a channel. A channel only moves forward, and Everyone never passes Early.',
  input: MoveChannelInput,
  permissions: { owner: isOwner },
  func: async ({ kysely }, { channel, version }) => {
    await kysely.transaction().execute(async (trx) => {
      const now = await offered(trx, channel)
      // Doing it twice changes nothing.
      if (now === version) return
      if (now && !newerVersion(version, now))
        throw new ConflictError(`${channel} already has ${now}. Versions only move forward.`)
      await trx
        .selectFrom('release')
        .select('version')
        .where('version', '=', version)
        .executeTakeFirstOrThrow(() => new NotFoundError(`${version} is not stored here.`))
      const early = channel === 'early' ? version : await offered(trx, 'early')
      if (!early || newerVersion(version, early))
        throw new ConflictError(`${version} has not been released to Early.`)
      const row = { name: channel, version, movedAt: new Date().toISOString() }
      await trx
        .insertInto('channel')
        .values(row)
        .onConflict((conflict) => conflict.column('name').doUpdateSet(row))
        .execute()
    })
  },
})

export const saveInvite = pikkuFunc({
  description:
    'Turn one invite on or off. Only the hash of its code arrives: names stay on the owner’s Mac.',
  input: InviteInput,
  permissions: { owner: isOwner },
  func: async ({ kysely }, { hash, channel, active }) => {
    const now = new Date().toISOString()
    await kysely
      .insertInto('invite')
      .values({ codeHash: hash, channel, active, createdAt: now, revokedAt: active ? null : now })
      .onConflict((conflict) =>
        conflict
          .column('codeHash')
          .doUpdateSet({ channel, active, revokedAt: active ? null : now }),
      )
      .execute()
  },
})
