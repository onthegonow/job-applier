import './lib/preview-guard.js'
import { pikkuConfig } from '#pikku/setup'
import { lockDataFolder } from './lib/data-lock.js'

/** The Mac app shows its own message for this exit code. */
const DATA_FOLDER_IN_USE = 75

// The config is built before any service exists, so the port and host cannot
// come from the `variables` service here.
export const createConfig = pikkuConfig(async () => {
  // The packaged server builds its config before it opens or migrates the
  // database, in both `serve` and `db migrate`. `pikku dev` sets no data folder.
  // oxlint-disable-next-line node/no-process-env, no-restricted-properties
  const dataDir = process.env.PIKKU_DATA_DIR
  if (dataDir) {
    await lockDataFolder(dataDir).catch((error: Error) => {
      process.stderr.write(`${error.message}\n`)
      process.exit(DATA_FOLDER_IN_USE)
    })
  }
  return {
    // oxlint-disable-next-line node/no-process-env, no-restricted-properties
    port: parseInt(process.env.API_PORT || '4003', 10),
    hostname: '127.0.0.1',
    // The dev database `pikku dev` and `pikku db` use.
    // oxlint-disable-next-line node/no-process-env, no-restricted-properties
    sqliteDb: process.env.JOB_APPLIER_RUNTIME_DB || '.pikku-runtime/dev.db',
  }
})
