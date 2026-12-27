import type {
  CoreConfig,
  CoreServices,
  CoreSingletonServices,
  CoreUserSession,
} from '@pikku/core/types'
import type { ContentService } from '@pikku/core/services'
import type { Kysely } from 'kysely'
import type { DB } from '#updates-db/schema.gen.js'
import type { ContentBucket } from '#pikku/backends/updates/content-buckets.gen.js'
import type { TypedSecretService } from '#pikku/secrets/pikku-secrets.gen.js'
import type { TypedVariablesService } from '#pikku/variables/pikku-variables.gen.js'

/** Who a bearer token turned out to be. Only the owner's release scripts send one. */
export interface UserSession extends CoreUserSession {
  userId: string
  role: 'owner'
}

export interface Config extends CoreConfig {
  port: number
  hostname: string
}

export interface SingletonServices extends CoreSingletonServices<Config> {
  variables: TypedVariablesService
  secrets: TypedSecretService
  kysely: Kysely<DB>
  content: ContentService<ContentBucket>
  /** Whether the server has a mail account to send bug reports with. */
  ownerMail: { ready: boolean }
}

export interface Services extends CoreServices<SingletonServices> {}
