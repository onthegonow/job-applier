// The real server with a made-up Google Sheet, kept in a file so it outlives a killed process.
import './record-outbound.js'
// oxlint-disable-next-line no-restricted-imports -- the made-up Sheet is a test file, not app data
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs'

// oxlint-disable-next-line node/no-process-env, no-restricted-properties -- set by the test that starts this process
const file = process.env.TEST_SHEET_FILE!
// oxlint-disable-next-line node/no-process-env, no-restricted-properties -- set by the test that starts this process
const mode = process.env.TEST_SHEET_MODE
type Sheet = Record<string, unknown[][]>
const load = () => JSON.parse(readFileSync(file, 'utf8')) as Sheet
const answer = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status })
const log = (line: string) => appendFileSync(file + '.log', line + '\n')

globalThis.fetch = Object.assign(
  async (input: string | URL | Request, init?: RequestInit) => {
    const path = decodeURIComponent(new URL(input instanceof Request ? input.url : input).pathname)
    if (mode === 'held' && init?.method === 'POST') log('writing')
    if (mode === 'refused') return answer({}, 401)
    if (init?.method !== 'POST') {
      log('read')
      return answer({ values: load()[/'(.+)'!/.exec(path)![1]!] })
    }
    // Hold the write until the test has saved an edit during it.
    while (mode === 'held' && !existsSync(file + '.go')) await new Promise((r) => setTimeout(r, 50))
    const sheet = load()
    for (const { range, values } of JSON.parse(init.body as string).data) {
      const [, tab, row] = /'(.+)'!A(\d+)/.exec(range)!
      sheet[tab!]![Number(row) - 1] = values[0]
    }
    writeFileSync(file, JSON.stringify(sheet))
    log('write')
    // Google has the rows, but this process never hears back.
    if (mode === 'silent') await new Promise(() => setInterval(() => existsSync(file), 1_000))
    return answer({}, mode === 'broken' ? 500 : 200)
  },
  { preconnect: () => undefined },
)
await import('./preview-server.js')
