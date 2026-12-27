// `bun run onboarding:sim`: an invented person and a scripted assistant set up a running app, step
// by step, in place of somebody who does it by hand. See "Onboarding simulation" in the README.
//
// By default it starts `dev:copy --onboarding` with a home folder of its own, so neither the
// person's files nor their settings are in reach. It never opens the real data.
import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import {
  asPlugin,
  assistantIds,
  collector,
  Deviation,
  refusal,
  requireEmpty,
  setUpPerson,
  type Access,
  type Line,
} from '../packages/functions/test/lib/onboarding-driver.js'
import {
  personas,
  type Persona,
} from '../packages/functions/test/lib/fixtures/onboarding/personas.js'

const checkout = fileURLToPath(new URL('..', import.meta.url))
const notesFile = join(checkout, '.pikku-runtime/dev-onboarding.json')
const support = join(homedir(), 'Library/Application Support')
const realData = join(support, 'Job Applier/Data')
const candidateData = join(support, 'Job Applier RC/Data')
const devData = join(checkout, 'scripts/dev-data.ts')

/** The access file in this folder, if its app is the one at this address. */
function accessIn(folder: string, app: URL): Access | null {
  const file = join(folder, 'local/assistant-access.json')
  if (!existsSync(file)) return null
  const access = JSON.parse(readFileSync(file, 'utf8')) as Access
  return new URL(access.url).port === app.port ? access : null
}

const resolved = (path: string) => (existsSync(path) ? realpathSync(path) : path)

/** Finds the app at this address among those a simulation may use, or throws. */
function reach(address: string) {
  const known = [candidateData]
  if (existsSync(notesFile)) {
    const { accessFile } = JSON.parse(readFileSync(notesFile, 'utf8')) as { accessFile: string }
    known.push(dirname(dirname(accessFile)))
  }
  const early = refusal(address, 'unknown', realData)
  if (early) throw new Deviation(early)
  const app = new URL(address)
  for (const folder of known.map(resolved)) {
    // Checked before anything in the folder is read.
    const why = refusal(address, folder, resolved(realData))
    if (why) throw new Deviation(why)
    const access = accessIn(folder, app)
    if (access) return access
  }
  throw new Deviation(refusal(address, null, realData)!)
}

const width = 11
const show = ({ who, text }: Line) => console.log(`${(who + ':').padEnd(width)}${text}`)
// The app looks at a task every 15 seconds. An installed one in the background took far longer.
const patience = { limitMs: 420_000, everyMs: 1000 }

async function run(persona: Persona, assistant: string, access: Access, home?: string) {
  console.log(`\n== ${persona.name}, main thread in ${assistant}: ${persona.about}\n`)
  const post = asPlugin(access)
  await requireEmpty(post)
  const options = { post, persona, assistant, home, tell: show, patience }
  await setUpPerson({ ...options, picks: collector.id })
}

/** The home folder of the invented person. */
function makeHome({ files }: Persona) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'job-applier-person-')))
  for (const { path, text, daysOld } of files) {
    const file = join(home, path)
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, text)
    const at = Date.now() / 1000 - daysOld * 86_400
    utimesSync(file, at, at)
  }
  // So that it also runs on a Mac without the assistant's app. Nothing here is ever opened.
  for (const path of collector.paths)
    if (path.startsWith('~/')) mkdirSync(join(home, path.slice(2)), { recursive: true })
  return home
}

let stop: (() => Promise<void>) | undefined

/** An empty app of its own for one person. It is removed afterwards, whatever happened. */
async function inOwnApp(persona: Persona, assistant: string) {
  const home = makeHome(persona)
  const env = { ...process.env, HOME: home }
  const command = ['--no-env-file', devData, 'copy', '--onboarding']
  const output: string[] = []
  console.log(`Starting an empty app for ${persona.name}. This takes about a minute.`)
  const app: ChildProcess = spawn(process.execPath, [...command, '--fresh'], {
    cwd: checkout,
    env,
    // A Ctrl-C reaches this script only, which then stops the app.
    detached: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  const ended = new Promise<void>((done) => app.once('close', () => done()))
  let stopped: Promise<void> | undefined
  const end = () =>
    (stopped ??= (async () => {
      app.kill('SIGTERM')
      await ended
      const done = spawnSync(process.execPath, [...command, '--done'], { cwd: checkout, env })
      rmSync(home, { recursive: true, force: true })
      if (done.status) throw new Error('The app could not be removed: ' + String(done.stderr))
    })())
  stop = end
  try {
    const accessFile = await new Promise<string>((ready, failed) => {
      for (const stream of [app.stdout!, app.stderr!])
        createInterface(stream).on('line', (line) => {
          output.push(line)
          const [, file] = /"accessFile": "(.+)"/.exec(line) ?? []
          if (file) ready(file)
        })
      void ended.then(() => failed(new Error('The app did not start:\n' + output.join('\n'))))
    })
    await run(persona, assistant, JSON.parse(readFileSync(accessFile, 'utf8')) as Access, home)
  } catch (error) {
    const trouble = output.filter((line) => /error|fail/i.test(line)).slice(-10)
    if (trouble.length) console.error('\nFrom the app:\n' + trouble.join('\n'))
    throw error
  } finally {
    await end()
    stop = undefined
  }
}

async function main() {
  const { values } = parseArgs({
    options: {
      persona: { type: 'string' },
      assistant: { type: 'string', default: collector.id },
      app: { type: 'string' },
    },
  })
  const { persona: name, assistant, app } = values
  const chosen = name ? personas.filter((each) => each.name === name) : personas
  if (!chosen.length)
    throw new Error(`Name one of these people: ${personas.map((each) => each.name).join(', ')}.`)
  if (!assistantIds.includes(assistant))
    throw new Error(`Name one of these assistants: ${assistantIds.join(', ')}.`)
  // An app can be set up once, so one that is already running takes one person.
  if (app) await run(chosen[0]!, assistant, reach(app))
  else for (const persona of chosen) await inOwnApp(persona, assistant)
  console.log('\nThe simulation went as scripted.')
}

for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const)
  process.on(signal, () => {
    void (stop?.() ?? Promise.resolve()).finally(() => process.exit(130))
  })
main().catch((error: unknown) => {
  console.error('\nStopped: ' + (error instanceof Error ? error.message : String(error)))
  process.exit(1)
})
