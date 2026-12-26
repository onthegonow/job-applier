import './lib/preview-guard.js'
import { pikkuConfig } from '#pikku/setup'

// The config is built before any service exists, so the port and host cannot
// come from the `variables` service here.
export const createConfig = pikkuConfig(async () => ({
  // oxlint-disable-next-line node/no-process-env, no-restricted-properties
  port: parseInt(process.env.API_PORT || '4003', 10),
  hostname: '127.0.0.1',
  // The dev database `pikku dev` and `pikku db` use.
  // oxlint-disable-next-line node/no-process-env, no-restricted-properties
  sqliteDb: process.env.JOB_APPLIER_RUNTIME_DB || '.pikku-runtime/dev.db',
}))
