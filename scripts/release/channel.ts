import base from '../../apps/app/src-tauri/tauri.conf.json' with { type: 'json' }
import mac from '../../apps/app/src-tauri/tauri.macos.conf.json' with { type: 'json' }
import dev from '../../apps/app/src-tauri/tauri.dev.conf.json' with { type: 'json' }
import rc from '../../apps/app/src-tauri/tauri.rc.conf.json' with { type: 'json' }

/**
 * What a build is called. `JOB_APPLIER_CHANNEL=rc` makes the release candidate, a separate app that
 * never updates itself. `dev` makes the window for a running `bun run dev:live`, which has no server
 * and is only for this Mac. Without it every value here is the release's, and Tauri gets no extra config.
 */
export const channels = {
  release: {
    name: base.productName,
    identifier: mac.identifier,
    file: 'Job-Applier',
    artifact: 'job-applier-mac',
    config: [] as string[],
  },
  rc: {
    name: rc.productName,
    identifier: rc.identifier,
    file: 'Job-Applier-RC',
    artifact: 'job-applier-mac-rc',
    // From apps/app, where Tauri is started.
    config: ['--config', 'src-tauri/tauri.rc.conf.json'],
  },
  dev: {
    name: dev.productName,
    identifier: dev.identifier,
    file: 'Job-Applier-Dev',
    artifact: 'job-applier-mac-dev',
    config: ['--config', 'src-tauri/tauri.dev.conf.json'],
  },
}
export type ChannelName = keyof typeof channels

export function channelName(value = process.env.JOB_APPLIER_CHANNEL): ChannelName {
  if (!value) return 'release'
  if (value !== 'rc' && value !== 'dev')
    throw new Error(`JOB_APPLIER_CHANNEL can only be rc or dev, not ${value}.`)
  return value
}
export const channel = channels[channelName()]

/** For the build workflow: the name of one value. */
if (import.meta.main) {
  const key = process.argv[2]
  if (key !== 'name' && key !== 'artifact') throw new Error('Use `name` or `artifact`.')
  console.log(channel[key])
}
