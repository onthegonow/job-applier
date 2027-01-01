import base from '../../apps/app/src-tauri/tauri.conf.json' with { type: 'json' }
import mac from '../../apps/app/src-tauri/tauri.macos.conf.json' with { type: 'json' }
import dev from '../../apps/app/src-tauri/tauri.dev.conf.json' with { type: 'json' }

/**
 * What a build is called: a release, or with `JOB_APPLIER_CHANNEL=dev` the window for a running
 * `bun run dev:live`, which has no server, never updates itself and is only for this Mac.
 */
export const channels = {
  release: {
    name: base.productName,
    identifier: mac.identifier,
    file: 'Job-Applier',
    config: [] as string[],
  },
  dev: {
    name: dev.productName,
    identifier: dev.identifier,
    file: 'Job-Applier-Dev',
    // From apps/app, where Tauri is started.
    config: ['--config', 'src-tauri/tauri.dev.conf.json'],
  },
}
type ChannelName = keyof typeof channels

export function channelName(value = process.env.JOB_APPLIER_CHANNEL): ChannelName {
  if (!value) return 'release'
  if (value !== 'dev') throw new Error(`JOB_APPLIER_CHANNEL can only be dev, not ${value}.`)
  return value
}
export const channel = channels[channelName()]
