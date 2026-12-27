import { pikkuConfig } from '#pikku/setup'

// The config is built before any service exists, so the port cannot come from `variables`.
export const createConfig = pikkuConfig(async () => ({
  // oxlint-disable-next-line node/no-process-env, no-restricted-properties
  port: parseInt(process.env.PORT || '7310', 10),
  // Only nginx on the same machine reaches it.
  hostname: '127.0.0.1',
  // The dev database `pikku dev` and `pikku db` use. The built server keeps its own under PIKKU_DATA_DIR.
  sqliteDb: '.pikku-runtime/dev.db',
}))
