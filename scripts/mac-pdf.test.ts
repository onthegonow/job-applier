// Checks both PDFs from the compiled Mac server: `bun run test:mac-pdf`, after
// `bun run package:standalone` or with JOB_APPLIER_SERVER naming the server inside
// the app. All data is synthetic. The development renderer needs Chrome or
// Playwright's Chromium on this Mac, for the comparison only.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs'
import { letterInputs } from '../packages/functions/src/job-applier/letters.js'
import { printResume, renderLetterPdf } from '../packages/functions/src/job-applier/pdf.js'
import { digest, jobApplierPaths } from '../packages/functions/src/job-applier/storage.js'

const built = process.env.JOB_APPLIER_SERVER
const repository = resolve(import.meta.dir, '..')

const contact = { name: 'Example Person', email: 'person@example.org', website: 'example.org' }
const resume = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Example Person</title><style>
  @page{size:A4;margin:0} *{box-sizing:border-box} body{margin:0;font:13px/1.4 Arial,sans-serif}
  .page{padding:42px} header{display:flex;justify-content:space-between;background:#eef}</style></head>
  <body><main class="page"><header><div><h1>Example Person</h1><div class="headline">Product Manager</div></div>
  <a href="mailto:person@example.org">person@example.org</a>
  <a href="https://www.linkedin.com/in/example">linkedin.com/in/example</a></header>
  <p>Led a résumé team — “quoted” work across medical devices, and ran discovery for five products over many years.</p>
  <article><strong>Lead</strong><span>— Example</span><ul>${'<li>Reviewed designs with the people who use them</li>'.repeat(30)}</ul></article>
  </main></body></html>`

async function read(pdf: Uint8Array) {
  const loading = getDocument({ data: new Uint8Array(pdf), useSystemFonts: true, verbosity: 0 })
  const document = await loading.promise
  let text = ''
  const links: string[] = []
  for (let number = 1; number <= document.numPages; number++) {
    const page = await document.getPage(number)
    const { items } = await page.getTextContent()
    text += items.map((item) => ('str' in item ? item.str : '')).join('')
    for (const { url } of await page.getAnnotations()) if (url) links.push(url)
  }
  const pages = document.numPages
  await loading.destroy()
  // Each engine splits a line into its own runs, so spacing is not comparable.
  return { pages, text: text.replace(/\s+/g, ''), links }
}

describe.skipIf(!built)('PDFs from the packaged Mac server', () => {
  const folder = mkdtempSync(join(tmpdir(), 'job applier pdf '))
  const server = join(folder, 'Job Applier.app/Contents/MacOS/pikku-server')
  const data = join(folder, 'Application Support')
  const elsewhere = join(folder, 'some where else')
  const port = 20_000 + Math.floor(Math.random() * 20_000)
  const origin = `http://127.0.0.1:${port}`
  let running: Bun.Subprocess | undefined

  const put = (path: string, value: unknown) => {
    const file = join(data, path)
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value))
  }
  const post = (path: string, body: unknown) =>
    fetch(origin + path, {
      method: 'POST',
      headers: { Origin: origin, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
  const letter = (text: string) => {
    const paths = jobApplierPaths(data)
    const jobs = JSON.parse(readFileSync(join(paths.opportunities, 'jobs.json'), 'utf8'))
    const { source } = letterInputs('42', jobs['42'], 'EU', paths).draft
    const draft = {
      region: 'EU' as const,
      title: 'Product Manager',
      company: 'Example',
      date: '2026-01-01',
      contact,
      text,
      source,
    }
    const saved = JSON.stringify(draft)
    put('local/applications/42/cover-letter.json', saved)
    return { draft, version: digest(saved) }
  }

  beforeAll(async () => {
    mkdirSync(dirname(server), { recursive: true })
    mkdirSync(elsewhere)
    copyFileSync(resolve(built!), server)
    const published = '%PDF-synthetic'
    put('local/resumes/published/EU/resume.pdf', published)
    put('local/resumes/published/EU/index.html', resume)
    put('local/resumes/published/EU/manifest.json', {
      region: 'EU',
      sha256: digest(published),
      html_sha256: digest(resume),
    })
    put('local/letter-profile.json', {
      linkedin: 'https://www.linkedin.com/in/example/',
      checked: '2026-01-01',
      stories: [],
      facts: [],
      management: {},
      technical: {},
    })
    put('outputs/opportunity-scout/archive/42/job.html', '<article>Product leadership</article>')
    put('outputs/opportunity-scout/jobs.json', {
      42: {
        id: '42',
        title: 'Product Manager',
        company: 'Example',
        url: 'https://www.linkedin.com/jobs/view/42/',
        review: { market: 'Berlin' },
        versions: [{ path: 'archive/42/job.html', saved: '2026-01-01' }],
      },
    })
    put('local/applications/42/tailor.json', { headline: 'AI Product Manager' })

    // Nothing is inherited: no PATH, no browser setting, no repository.
    const env = {
      HOME: folder,
      HOST: '127.0.0.1',
      PORT: String(port),
      FRONTEND_URL: origin,
      PIKKU_DATA_DIR: data,
      JOB_APPLIER_ROOT: data,
      PIKKU_MIGRATIONS_DIR: join(repository, 'db/sqlite'),
      BETTER_AUTH_SECRET: 'synthetic-test-secret-of-at-least-32-bytes',
      PIKKU_CONTENT_SIGNING_KEY: 'synthetic-test-signing-key-of-32-bytes',
    }
    const options = { env, cwd: elsewhere }
    const migrated = Bun.spawnSync([server, 'db', 'migrate'], options)
    if (migrated.exitCode !== 0)
      throw new Error(`The server could not migrate: ${migrated.stdout}${migrated.stderr}`)
    const log = Bun.file(join(folder, 'server.log'))
    running = Bun.spawn([server], { ...options, stdout: log, stderr: log })
    for (let attempt = 0; attempt < 150; attempt++) {
      if (
        await fetch(origin + '/app').then(
          (r) => r.ok,
          () => false,
        )
      )
        return
      await Bun.sleep(200)
    }
    throw new Error('The server did not start: ' + (await log.text()))
  }, 60_000)

  afterAll(async () => {
    running?.kill()
    await running?.exited
    rmSync(folder, { recursive: true, force: true })
  })

  test('the résumé matches the development renderer', async () => {
    const start = await post('/job-applier/runs/application', {
      jobId: '42',
      region: 'EU',
      source: 'manual',
    })
    expect(start.ok).toBe(true)
    const { runId } = (await start.json()) as { runId: string }
    const run = `${origin}/job-applier/runs/${runId}`
    const headers = { Origin: origin }
    let state = { status: '', waitingForReview: false }
    for (let attempt = 0; attempt < 120; attempt++) {
      state = (await (await fetch(run, { headers })).json()) as typeof state
      if (state.waitingForReview || state.status === 'failed') break
      await Bun.sleep(500)
    }
    expect(state).toMatchObject({ waitingForReview: true })
    const pdf = await read(await (await fetch(run + '/resume', { headers })).bytes())

    const [html] = readdirSync(data, { recursive: true, encoding: 'utf8' }).filter((path) =>
      path.endsWith('Example-Person-EU.html'),
    )
    const development = await read(await printResume(readFileSync(join(data, html), 'utf8')))
    expect(pdf).toEqual(development)
    expect(pdf.pages).toBe(1)
    expect(pdf.text).toContain('AIProductManager')
    expect(pdf.links).toEqual(['mailto:person@example.org', 'https://www.linkedin.com/in/example'])
  }, 90_000)

  test('the cover letter matches the development renderer', async () => {
    const { draft, version } = letter('Dear team,\n\nI build software — “safely” — for clinics.')
    const print = async (action: 'preview' | 'export') => {
      const response = await post('/editor/printCoverLetter', { id: '42', action, version })
      const body = (await response.json()) as { base64: string }
      expect(body).toHaveProperty('base64')
      return Buffer.from(body.base64, 'base64')
    }
    const preview = await print('preview')
    expect(preview.subarray(0, 4).toString('latin1')).toBe('\x89PNG')
    // A4 at two pixels per point.
    expect([preview.readUInt32BE(16), preview.readUInt32BE(20)]).toEqual([1191, 1684])
    const pdf = await read(await print('export'))
    expect(pdf).toEqual(await read(await renderLetterPdf(draft)))
    expect(pdf.pages).toBe(1)
    expect(pdf.text).toContain('safely')
  }, 60_000)

  test('a letter that does not fit is refused with the reason', async () => {
    const { version } = letter('A sentence that fills the page. '.repeat(400))
    const response = await post('/editor/printCoverLetter', {
      id: '42',
      action: 'preview',
      version,
    })
    expect(response.status).toBe(422)
    expect(await response.text()).toContain('This exceeds one page. Shorten the letter')
  }, 60_000)

  test('no path from the build Mac is inside the server', () => {
    const binary = readFileSync(resolve(built!))
    for (const path of [homedir(), repository])
      for (const encoding of ['utf8', 'utf16le'] as const)
        expect(binary.includes(Buffer.from(path, encoding))).toBe(false)
  })
})
