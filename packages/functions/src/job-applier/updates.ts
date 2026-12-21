import { latestRelease } from './storage.js'
import app from '../../../../package.json' with { type: 'json' }

export function newerVersion(candidate: string, installed: string) {
  const current = installed.split('.').map(Number)
  const next = candidate.split('.').map(Number)
  const difference = next.findIndex((part, index) => part !== current[index])
  return difference !== -1 && next[difference] > current[difference]
}

export async function checkUpdates(load = latestRelease) {
  const installed = app.version
  const unavailable = { installed, latest: null, available: false }
  try {
    const release = await load()
    if (release?.draft !== false || release.prerelease !== false) return unavailable
    const tag = release.tag_name
    if (typeof tag !== 'string' || !/^v(?:0|[1-9]\d*)(?:\.(?:0|[1-9]\d*)){2}$/.test(tag))
      return unavailable
    const latest = tag.slice(1)
    return { installed, latest, available: newerVersion(latest, installed) }
  } catch {
    // Includes no published release, offline, timeout, missing gh and private repo access.
    return unavailable
  }
}
