// Pikku records each function's absolute source path in the server bundle, which
// would ship the builder's home folder and user name. Run this between
// `pikku deploy plan` and `pikku deploy apply --from-plan`: it makes the paths
// relative to the repository before Bun compiles the bundle.
import { Glob } from 'bun'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'

const unit = resolve('.deploy/standalone/root')
const root = resolve('.') + '/'
// The check below looks for the home folder, so it proves nothing for a checkout elsewhere.
if (!root.startsWith(homedir() + '/'))
  throw new Error('Build from a repository inside your home folder.')
if (!(await Bun.file(join(unit, 'bundle.js')).exists()))
  throw new Error('Run `pikku deploy plan -p standalone` first.')
for await (const name of new Glob('bundle*.js').scan({ cwd: unit })) {
  const file = join(unit, name)
  const text = (await Bun.file(file).text()).replaceAll(root, '')
  if (text.includes(homedir())) throw new Error(`${name} still contains a path from this Mac.`)
  await Bun.write(file, text)
}
