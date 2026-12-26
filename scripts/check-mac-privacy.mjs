// Finds personal details of whoever built the app inside it:
//   bun scripts/check-mac-privacy.mjs [path to app]
// The certificate names its owner in every signature, and the bundle identifier is
// public, so those two may appear. Nothing here is printed except which kind of
// detail was found and where.
import { Glob } from 'bun'
import { readFileSync } from 'node:fs'
import { homedir, userInfo } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import conf from '../apps/app/src-tauri/tauri.macos.conf.json' with { type: 'json' }
import { builtApp } from './sign-mac.mjs'

const certificate = 'developer id application: '
const output = (...command) => Bun.spawnSync(command).stdout.toString().trim()

function details() {
  const fullName = output('/usr/bin/id', '-F')
  const found = {
    'the home folder': homedir(),
    'the account name': userInfo().username,
    'the full name': fullName,
    'the surname': fullName.split(' ').at(-1),
    'the email address': output('git', 'config', 'user.email'),
    'the project folder': basename(dirname(resolve('.'))),
  }
  // A short word would match by chance, and prove nothing.
  return Object.entries(found).filter(([, text]) => text && text.length > 4)
}

/** Every detail found in `app`, as "what in which file at which offset". */
export function leaks(app = builtApp) {
  const identifier = Buffer.from(conf.identifier)
  const found = []
  for (const name of new Glob('**/*').scanSync({ cwd: app, dot: true })) {
    // Lower case without moving a byte.
    const bytes = readFileSync(join(app, name))
    for (let at = 0; at < bytes.length; at++)
      if (bytes[at] >= 65 && bytes[at] <= 90) bytes[at] += 32
    for (const [what, text] of details())
      for (const encoding of ['utf8', 'utf16le']) {
        const wanted = Buffer.from(text.toLowerCase(), encoding)
        for (let at = bytes.indexOf(wanted); at !== -1; at = bytes.indexOf(wanted, at + 1)) {
          const inIdentifier = bytes
            .subarray(Math.max(0, at - identifier.length), at + identifier.length)
            .includes(identifier)
          const inCertificate = bytes.subarray(Math.max(0, at - 400), at).includes(certificate)
          if (!inIdentifier && !inCertificate) found.push(`${what} in ${name} at ${at}`)
        }
      }
  }
  return found
}

if (import.meta.main) {
  const found = leaks(process.argv[2] && resolve(process.argv[2]))
  if (found.length) throw new Error(`Personal details in the app:\n${found.join('\n')}`)
  console.log(
    `None of these are in the app: ${details()
      .map(([what]) => what)
      .join(', ')}.`,
  )
}
