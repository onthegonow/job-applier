import { InMemoryRateLimitService } from '@pikku/core/services'
import { pikkuPlatformServices } from '#pikku/setup'

/** Named by deploy/build.ts. It counts callers in memory, so no address is ever stored. */
export const createPlatformServices = pikkuPlatformServices(() => ({
  rateLimitService: new InMemoryRateLimitService(),
}))
