import { pikkuAuth } from '#pikku/auth'
import { authBearer } from '#pikku/middleware'
import { defineSecret } from '#pikku/secrets'
import { defineVariable } from '#pikku/variables'
import type { Kysely } from 'kysely'
import { z } from 'zod'
import type { DB } from '#updates-db/schema.gen.js'
import { codeHash, codePattern, type Channel } from '../../../release/layout.ts'
import type { SingletonServices, UserSession } from './application-types.js'

export const OwnerTokenSchema = z.string().min(32)
defineSecret({
  name: 'UPDATES_OWNER_TOKEN',
  displayName: 'Owner token',
  description:
    'What the release scripts on the owner’s Mac send. It is kept in the server’s environment file and in that Mac’s Keychain, and nowhere else.',
  secretId: 'UPDATES_OWNER_TOKEN',
  schema: OwnerTokenSchema,
})

export const OriginSchema = z.url()
defineVariable({
  name: 'UPDATES_ORIGIN',
  displayName: 'Public address',
  description:
    'The address installed copies ask, such as https://updates.benpollack.tech. Download links are made on it, because the app refuses any other.',
  variableId: 'UPDATES_ORIGIN',
  schema: OriginSchema,
})

const owner: UserSession = { userId: 'owner', role: 'owner' }
/** The release scripts. Without the secret in the environment nobody is the owner. */
export const ownerToken = authBearer({
  token: { secretId: 'UPDATES_OWNER_TOKEN', userSession: owner },
})

/** The invite a code belongs to, while it is on. */
export async function invited(kysely: Kysely<DB>, code: string): Promise<UserSession | null> {
  if (!codePattern.test(code)) return null
  const invite = await kysely
    .selectFrom('invite')
    .select(['codeHash', 'channel'])
    .where('codeHash', '=', await codeHash(code))
    .where('active', '=', true)
    .executeTakeFirst()
  if (!invite) return null
  return { userId: invite.codeHash, role: 'invited', channel: invite.channel as Channel }
}

/** One invited person, by the code their app sends. A code that is off answers 401. */
export const inviteCode = authBearer({
  verify: (code, services) => invited((services as SingletonServices).kysely, code),
})

export const isOwner = pikkuAuth(async (_services, session) => session?.role === 'owner')
export const isInvited = pikkuAuth(async (_services, session) => session?.role === 'invited')
