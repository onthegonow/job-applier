// One version everywhere, and an updater that is as strict as it was decided to be.
import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import app from '../package.json' with { type: 'json' }
import mac from '../apps/app/src-tauri/tauri.macos.conf.json' with { type: 'json' }
import dev from '../apps/app/src-tauri/tauri.dev.conf.json' with { type: 'json' }
import rc from '../apps/app/src-tauri/tauri.rc.conf.json' with { type: 'json' }
import updateTest from '../apps/app/src-tauri/tauri.updatetest.conf.json' with { type: 'json' }
import { installedVersion } from '../packages/functions/src/job-applier/updates.js'
import { appFolders } from '../packages/functions/src/providers/adapters/plugin-files.js'
import settings from '../release/settings.json' with { type: 'json' }
import { versionPattern } from '../release/version.ts'
import { channelName, channels } from './release/channel.ts'

const shell = resolve(import.meta.dir, '../apps/app/src-tauri')

test('the bundle and the server take their version from the same package.json', () => {
  expect(app.version).toMatch(versionPattern)
  expect(JSON.parse(readFileSync(join(shell, mac.version), 'utf8')).name).toBe('@project/root')
  expect(installedVersion).toBe(app.version)
})

test('the released app checks every signature, over HTTPS, on the one address', () => {
  // Every setting is listed, so a switch that weakens a check cannot be added unseen.
  expect(Object.keys(mac.plugins.updater).toSorted()).toEqual([
    'endpoints',
    'pubkey',
    'requireSignedVersion',
  ])
  expect(mac.plugins.updater.requireSignedVersion).toBe(true)
  expect(mac.plugins.updater.endpoints).toEqual([
    `${settings.updateOrigin}/v1/updates/{{target}}/{{arch}}/{{current_version}}`,
  ])
  expect(settings.updateOrigin).toStartWith('https://')
  for (const file of ['tauri.conf.json', 'tauri.macos.conf.json'])
    expect(readFileSync(join(shell, file), 'utf8')).not.toMatch(/dangerous|allowDowngrades/i)
  expect(readFileSync(join(shell, 'src/update.rs'), 'utf8')).not.toMatch(
    /danger_accept|dangerous|version_comparator|allow_downgrades/,
  )
})

test('the release candidate is another app that cannot update, and a release knows nothing of it', () => {
  expect(channelName('')).toBe('release')
  expect(channelName('rc')).toBe('rc')
  expect(() => channelName('beta')).toThrow('can only be rc')
  expect(channels.release).toEqual({
    name: 'Job Applier',
    identifier: 'tech.benpollack.job-applier',
    file: 'Job-Applier',
    artifact: 'job-applier-mac',
    config: [],
  })
  // Everything it changes. The rest comes from the release's own files.
  expect(rc).toEqual({
    $schema: 'https://schema.tauri.app/config/2',
    productName: appFolders.rc,
    identifier: 'tech.benpollack.jobapplier.rc',
    plugins: { updater: { pubkey: '', endpoints: [] } },
  })
  expect(channels.release.name).toBe(appFolders.dev)
  // The window for `dev:live`: no server in it, and no update either.
  expect(dev).toEqual({
    $schema: 'https://schema.tauri.app/config/2',
    productName: 'Job Applier Dev',
    identifier: 'tech.benpollack.jobapplier.dev',
    bundle: { externalBin: null, resources: null },
    plugins: { updater: { pubkey: '', endpoints: [] } },
  })
  for (const file of ['tauri.conf.json', 'tauri.macos.conf.json'])
    expect(readFileSync(join(shell, file), 'utf8')).not.toMatch(/\bRC\b|\.rc\b/)
})

test('only the UpdateTest build may use plain HTTP, and it is a different app', () => {
  expect(updateTest.identifier).toBe(`${mac.identifier}.updatetest`)
  expect(updateTest.productName).not.toBe('Job Applier')
  expect(updateTest.plugins.updater).toEqual({
    pubkey: 'MADE_FOR_EACH_RUN_BY_SCRIPTS_UPDATE_E2E',
    endpoints: ['http://127.0.0.1:1/v1/updates/{{target}}/{{arch}}/{{current_version}}'],
    dangerousInsecureTransportProtocol: true,
    requireSignedVersion: true,
  })
})
