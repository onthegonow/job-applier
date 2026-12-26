// bun run invite:add <name> [--early] · bun run invite:list · bun run invite:off <name>
import { join } from 'node:path'
import settings from '../release/settings.json' with { type: 'json' }
import { chooseBucket } from './release/bucket.ts'
import { addInvite, listInvites, namesFile, turnOff } from './release/invites.ts'

const { bucket, rest, dryRun } = chooseBucket(process.argv.slice(2))
const file = dryRun ? join(dryRun, 'names.json') : namesFile
const [command, ...words] = rest
const name = words.filter((word) => word !== '--early').join(' ')

if (command === 'add') {
  const code = await addInvite(bucket, file, name, words.includes('--early') ? 'early' : 'everyone')
  console.log(`Invite for ${name}. This is shown once, so send it now.`)
  console.log(`Install link: ${settings.updateOrigin}/install/${code}`)
  console.log(`Code to enter in the app: ${code}`)
} else if (command === 'list') {
  for (const line of listInvites(file)) console.log(line)
} else if (command === 'off') {
  turnOff(bucket, file, name)
  console.log(`${name} gets no more downloads or updates. A copy they have keeps working.`)
} else throw new Error('Use add, list or off.')
