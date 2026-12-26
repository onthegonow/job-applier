// U4: does a registered background service survive having its app swapped?
//
//   bun scripts/update-trial.ts --yes-register "Developer ID Application"
//
// Run it by hand on the owner's Mac. It answers three questions the Mac work depends on:
// does macOS keep the login item on, does the service come back on the same port, and can
// the new version read the old one's Keychain item without a prompt. It also shows whether
// the service can be stopped without macOS starting it again.
//
// It builds a tiny app of its own, "Job Applier UpdateTrial". It registers that as a login
// item, writes one made-up Keychain item, and removes both at the end. It never touches Job
// Applier, its data or port 7104.
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

if (process.platform !== 'darwin') throw new Error('This trial needs a Mac.')
const [consent, identity] = process.argv.slice(2)
if (consent !== '--yes-register' || !identity)
  throw new Error('Read the top of this file, then pass --yes-register and a signing identity.')

const port = 17_620
const id = 'tech.benpollack.job-applier.updatetrial'
const label = `${id}.service`
const name = 'Job Applier UpdateTrial'
// macOS only registers a service from a place that lasts, so not from a temporary folder.
const applications = join(homedir(), 'Applications')
const installed = join(applications, `${name}.app`)
const work = mkdtempSync(join(homedir(), '.job-applier-update-trial-'))
const run = (program: string, ...args: string[]) =>
  execFileSync(program, args, { encoding: 'utf8' }).trim()

const source = (version: string) => `
import Foundation
import Network
import Security
import ServiceManagement

let version = "${version}"
let service = SMAppService.agent(plistName: "${label}.plist")
let item: [String: Any] = [
  kSecClass as String: kSecClassGenericPassword,
  kSecAttrService as String: "${id}",
  kSecAttrAccount as String: "trial",
]

func readItem() -> String {
  var query = item
  query[kSecReturnData as String] = true
  // A prompt counts as a failure, so it is never shown.
  SecKeychainSetUserInteractionAllowed(false)
  var found: CFTypeRef?
  let status = SecItemCopyMatching(query as CFDictionary, &found)
  guard status == errSecSuccess, let data = found as? Data else { return "failed \\(status)" }
  return String(decoding: data, as: UTF8.self)
}

switch CommandLine.arguments.dropFirst().first {
case "swap":
  let paths = CommandLine.arguments
  guard renamex_np(paths[2], paths[3], UInt32(RENAME_SWAP)) == 0 else { perror("swap"); exit(1) }
case "register":
  var add = item
  add[kSecValueData as String] = Data("made-up".utf8)
  SecItemDelete(item as CFDictionary)
  print("keychain write: \\(SecItemAdd(add as CFDictionary, nil))")
  do { try service.register() } catch { print("register: \\(error)") }
  print(service.status.rawValue)
case "status":
  print(service.status.rawValue)
case "unregister":
  SecItemDelete(item as CFDictionary)
  do { try service.unregister() } catch { print("unregister: \\(error)") }
case "serve":
  signal(SIGTERM, SIG_IGN)
  let stop = DispatchSource.makeSignalSource(signal: SIGTERM, queue: .main)
  // Asked to stop, so it ends as finished. launchd must then leave it alone.
  stop.setEventHandler { exit(0) }
  stop.resume()
  let listener = try! NWListener(using: .tcp, on: ${port})
  listener.newConnectionHandler = { connection in
    connection.start(queue: .main)
    let text = "\\(version) \\(getpid()) \\(readItem())"
    let reply = "HTTP/1.1 200 OK\\r\\nContent-Length: \\(text.utf8.count)\\r\\nConnection: close\\r\\n\\r\\n\\(text)"
    connection.receive(minimumIncompleteLength: 1, maximumLength: 4096) { _, _, _, _ in
      connection.send(content: Data(reply.utf8), completion: .contentProcessed { _ in connection.cancel() })
    }
  }
  listener.start(queue: .main)
  dispatchMain()
default:
  print(version)
}
`

const plist = (entries: string) =>
  `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0"><dict>${entries}</dict></plist>\n`
const text = (key: string, value: string) => `<key>${key}</key><string>${value}</string>`

function build(version: string) {
  const app = join(work, version, `${name}.app`)
  const programs = join(app, 'Contents/MacOS')
  const agents = join(app, 'Contents/Library/LaunchAgents')
  mkdirSync(programs, { recursive: true })
  mkdirSync(agents, { recursive: true })
  writeFileSync(
    join(app, 'Contents/Info.plist'),
    plist(
      text('CFBundleIdentifier', id) +
        text('CFBundleName', name) +
        text('CFBundleExecutable', 'trial') +
        text('CFBundlePackageType', 'APPL') +
        text('CFBundleShortVersionString', version) +
        text('CFBundleVersion', version) +
        text('LSMinimumSystemVersion', '13.0'),
    ),
  )
  writeFileSync(
    join(agents, `${label}.plist`),
    plist(
      text('Label', label) +
        text('BundleProgram', 'Contents/MacOS/trial') +
        '<key>ProgramArguments</key><array><string>trial</string><string>serve</string></array>' +
        '<key>RunAtLoad</key><true/>' +
        // Started again after a crash, and left alone after a clean end.
        '<key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>',
    ),
  )
  const main = join(work, `${version}.swift`)
  writeFileSync(main, source(version))
  run('/usr/bin/xcrun', 'swiftc', '-O', '-o', join(programs, 'trial'), main)
  run(
    '/usr/bin/codesign',
    '--force',
    '--options',
    'runtime',
    '--timestamp',
    '--sign',
    identity!,
    app,
  )
  return app
}

const trial = (...args: string[]) => run(join(installed, 'Contents/MacOS/trial'), ...args)
async function answer(seconds: number) {
  for (let left = seconds * 5; left > 0; left--) {
    const found = await fetch(`http://127.0.0.1:${port}`)
      .then((response) => response.text())
      .catch(() => null)
    if (found) return found
    await Bun.sleep(200)
  }
  return null
}
const results: string[] = []
function record(question: string, good: boolean, seen: string) {
  results.push(`${good ? 'YES' : 'NO '}  ${question}  (${seen})`)
  console.log(results.at(-1))
}

if (existsSync(installed))
  throw new Error(`${installed} is left over from an earlier run. Remove it first.`)
if (await answer(1)) throw new Error(`Something already answers on port ${port}.`)
const domain = `gui/${process.getuid!()}/${label}`
try {
  const old = build('1.0.0')
  const next = build('1.0.1')
  mkdirSync(applications, { recursive: true })
  run('/usr/bin/ditto', old, installed)
  console.log(trial('register'))
  console.log(
    'If macOS asks, allow it in System Settings, General, Login Items. Waiting 60 seconds.',
  )
  const first = await answer(60)
  if (!first) throw new Error('The service never started, so there is nothing to test.')
  record('The first version runs and reads its Keychain item', first.endsWith('made-up'), first)
  const enabled = trial('status')

  spawnSync('/bin/launchctl', ['kill', 'SIGTERM', domain])
  await Bun.sleep(12_000)
  const stayed = await answer(1)
  record('Asked to stop, it stays stopped', !stayed, stayed ?? 'no answer after 12 seconds')

  // As Tauri's updater does it: one atomic exchange, then the old app is deleted.
  trial('swap', next, installed)
  rmSync(next, { recursive: true, force: true })
  run('/usr/bin/touch', installed)
  spawnSync('/bin/launchctl', ['kickstart', domain])
  const second = await answer(20)
  record(
    'The new version answers on the same port',
    second?.startsWith('1.0.1') ?? false,
    second ?? 'no answer',
  )
  record(
    'The new version reads the Keychain item with no prompt',
    second?.endsWith('made-up') ?? false,
    second ?? 'no answer',
  )
  const after = trial('status')
  record(
    'The login item is still on',
    after === enabled && after === '1',
    `${enabled} before, ${after} after`,
  )
  console.log(
    '\nNow restart the Mac, if you can, before trusting the last answer: it is only read here.',
  )
} finally {
  if (existsSync(installed)) {
    spawnSync(join(installed, 'Contents/MacOS/trial'), ['unregister'], { stdio: 'inherit' })
    spawnSync('/bin/launchctl', ['bootout', domain])
    rmSync(installed, { recursive: true, force: true })
  }
  rmSync(work, { recursive: true, force: true })
  console.log('\nCopy these lines into docs/cloud/updates-report.md:\n' + results.join('\n'))
}
