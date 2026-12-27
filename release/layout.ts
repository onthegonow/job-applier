// What the update server keeps (apps/updates), under the names the release scripts use.
export const channels = ['early', 'everyone'] as const
export type Channel = (typeof channels)[number]

/** The newest version a channel offers. It only moves forward. */
export type Pointer = { version: string }
export type Release = {
  version: string
  notes: string
  /** RFC 3339 */
  date: string
  /** Of the update archive, made with the updater key. */
  signature: string
  sha256: string
  /** The source commit it was built from. */
  commit: string
}

export const channelKey = (channel: Channel) => `channels/${channel}.json`
export const releaseKey = (version: string) => `releases/${version}/release.json`
export const archiveKey = (version: string) => `releases/${version}/app.tar.gz`
export const imageKey = (version: string) => `releases/${version}/app.dmg`
