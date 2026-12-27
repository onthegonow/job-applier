import { pikkuAuth } from '#pikku/auth'
import { authBearer } from '#pikku/middleware'
import { defineSecret } from '#pikku/secrets'
import { defineVariable } from '#pikku/variables'
import { z } from 'zod'
import type { UserSession } from './application-types.js'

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

export const isOwner = pikkuAuth(async (_services, session) => session?.role === 'owner')
