import type { Kysely } from 'kysely'
import type { DB } from '#job-db/schema.gen.js'
import type { Provider } from '../contract.js'
import { claudeDesktopProvider } from './claude-desktop.js'
import { codexProvider } from './codex-text.js'

/** Every text provider. The first is used until a person can choose one. */
export const textProviders = (kysely: Kysely<DB>): [Provider, ...Provider[]] => [
  codexProvider({ kysely }),
  claudeDesktopProvider({ kysely }),
]
