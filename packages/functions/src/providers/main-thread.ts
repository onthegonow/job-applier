import type { z } from 'zod'
import type { MainThreadView } from '../functions/providers/provider.schemas.js'
import { checkState, isWokenBy, type Binding } from '../job-applier/lead-feed.js'
import { assistantApps } from './adapters/apps.js'

/**
 * The main thread as people see it. `listened` is when the plugin's waiter last called in, which is
 * how a thread without a schedule shows that it is there.
 */
export function mainThreadOf(
  binding: Binding,
  listened: number | null = null,
): z.infer<typeof MainThreadView> {
  const { id, name, wokenBy } = assistantApps.find((app) => isWokenBy(binding, app.wokenBy))!
  const boundAt = binding.bound ?? null
  const about = { assistant: id, name, wokenBy, boundAt }
  if (wokenBy === 'heartbeat')
    return { ...about, lastCheck: binding.polled ?? null, state: checkState(binding) }
  // A call from before this thread was chosen came from another one.
  const lastCheck = listened && listened >= (boundAt ?? 0) ? listened : null
  return { ...about, lastCheck, state: lastCheck ? 'checking' : 'waiting' }
}
