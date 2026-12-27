import { z } from 'zod'
import { channels, codePattern } from '../../../release/layout.ts'
import { versionPattern } from '../../../release/version.ts'

const version = z.string().regex(versionPattern)
const channel = z.enum(channels)

export const NoInput = z.object({})
export const HealthOutput = z.object({ ok: z.literal(true) })

export const CheckUpdateInput = z.object({
  target: z.string().max(32),
  arch: z.string().max(32),
  current: version,
})
/** What Tauri's updater reads. Nothing is returned when there is no newer version. */
export const CheckUpdateOutput = z
  .object({
    version,
    notes: z.string(),
    pub_date: z.string(),
    url: z.string(),
    signature: z.string(),
  })
  .optional()

export const InstallLinkInput = z.object({ code: z.string().regex(codePattern) })

export const ChannelInput = z.object({ channel })
export const ChannelOutput = z.object({ version })
export const MoveChannelInput = z.object({ channel, version })

export const ReleaseInput = z.object({ version })
/** The same fields the release scripts keep: see `Release` in release/layout.ts. */
export const ReleaseOutput = z.object({
  version,
  notes: z.string().max(20_000),
  date: z.iso.datetime({ offset: true }),
  signature: z.string().min(1).max(4000),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  commit: z.string().regex(/^[0-9a-f]{40}$/),
})

export const UploadInput = z.object({ version, file: z.enum(['archive', 'image']) })
export const UploadOutput = z.object({ uploadUrl: z.string(), uploadMethod: z.string() })

export const InviteInput = z.object({
  hash: z.string().regex(/^[0-9a-f]{64}$/),
  channel,
  active: z.boolean(),
})
