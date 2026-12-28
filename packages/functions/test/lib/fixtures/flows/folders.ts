// The made-up folders that scenarios run on, and the guards that keep them there.
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve, sep } from 'node:path'
import { chatGptApp, claudeApp } from '../../../../src/providers/adapters/apps.js'
import { pluginId } from '../../../../src/providers/adapters/plugin-files.js'
import { migratedFile, syntheticFiles } from '../synthetic.js'
import { filledDatabase } from '../workspace.js'

// A process that already runs inside a flow's folders is told where they are.
const temporary = realpathSync(process.env.FLOW_TEMPORARY ?? tmpdir())
// Shared with the unit tests: the migrated and the filled database, which take long to build.
process.env.JOB_APPLIER_TEST_CACHE ??= join(temporary, 'job-applier-test-cache')

/** Where somebody's real app answers: the tracker, and the installed Mac apps. */
const realPorts = ['7104', '7204', '7205']

/** Throws unless this is an address on this Mac that no real app has. */
export function guardAddress(address: string) {
  const { protocol, hostname, port } = new URL(address)
  if (protocol !== 'http:' || hostname !== '127.0.0.1' || !port || realPorts.includes(port))
    throw new Error(`Refused: ${address} is not the address of a flow’s own app.`)
}
/** Throws unless this path is inside the temporary folder. A real data folder never is. */
export function guardFolder(folder: string) {
  const real = existsSync(folder) ? realpathSync(folder) : resolve(folder)
  if (!real.startsWith(temporary + sep))
    throw new Error(`Refused: ${folder} is not a temporary folder.`)
}

/** A file the app wrote for the person, such as an exported PDF, as text. */
export function writtenText(path: string) {
  guardFolder(path)
  return readFileSync(path, 'utf8')
}

/** A request that can only reach a flow's own app. */
export const guardedFetch = async (request: Request) => {
  guardAddress(request.url)
  return fetch(request, { redirect: 'error' })
}

/** How long an approved message can be taken back here. The app itself gives 15 seconds. */
export const approvalSeconds = 3

const prefix = 'job-applier-flow-'
const running = (pid: number) => {
  try {
    return process.kill(pid, 0)
  } catch (error) {
    // Another user's process has this number now.
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}
/** Removes what a killed run left behind. The name of each folder has the run's process in it. */
function removeLeftovers() {
  for (const name of readdirSync(temporary)) {
    const pid = name.startsWith(prefix) && Number(/-(\d+)-[^-]+$/.exec(name)?.[1])
    if (pid && !running(pid)) rmSync(join(temporary, name), { recursive: true, force: true })
  }
}

/** The temporary folders of one run, before its server starts. */
export async function flowFolders(data: 'empty' | 'filled') {
  removeLeftovers()
  const base = realpathSync(mkdtempSync(join(temporary, `${prefix}${data}-${process.pid}-`)))
  const at = (path: string) => join(base, path)
  const [home, root] = [at('home'), at('app')]
  for (const folder of [home, at('tmp'), at('settings'), at('Claude.app'), at('browser')])
    mkdirSync(folder, { recursive: true })
  mkdirSync(join(root, 'local'), { recursive: true })
  const file = join(root, 'data/pikku.db')
  if (data === 'filled') {
    syntheticFiles(root)
    await filledDatabase(file)
    // This tracker's main thread is in the same assistant.
    writeFileSync(join(root, 'local/settings.json'), JSON.stringify({ provider: claudeApp.id }))
  } else await migratedFile(file)
  const put = (path: string, text: string) => {
    mkdirSync(dirname(at(path)), { recursive: true })
    writeFileSync(at(path), text)
    return at(path)
  }
  // Both assistants and a browser look installed. None of them can start: these are not programs.
  const chatGpt = at('no-program')
  writeFileSync(chatGpt, '')
  writeFileSync(
    at('settings/settings.json'),
    JSON.stringify({ enabledPlugins: { [pluginId]: true } }),
  )
  return {
    base,
    home,
    root,
    /** More variables for the server, or other values for the ones below. */
    env: {
      [chatGptApp.override]: chatGpt,
      [claudeApp.override]: at('Claude.app'),
      CLAUDE_CONFIG_DIR: at('settings'),
      JOB_APPLIER_CLAUDE_BIN: at('no-program'),
      JOB_APPLIER_BROWSER_BIN: at('browser'),
      CODEX_HOME: at('settings'),
    } as Record<string, string>,
    /** Stand-in programs the server may start. Everything else is refused. */
    programs: [] as string[],
    /** Writes a file, such as `app/local/profile.json` in the data folder, and gives its path. */
    put,
    /** Writes a program of a few lines of JavaScript and lets the server start it. */
    program(file: string, code: string) {
      const path = put(file, `#!${process.execPath} --no-env-file\n${code}`)
      chmodSync(path, 0o700)
      this.programs.push(path)
      return path
    },
    remove: () => rmSync(base, { recursive: true, force: true }),
  }
}
