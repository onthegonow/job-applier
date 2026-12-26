// Runs in its own process. A preview may start the PDF renderer and nothing else.
import { runRenderer } from '../../../src/lib/preview-guard.js'
import { spawn } from 'node:child_process'
import { join } from 'node:path'
import { desktopPdf } from '../../../src/job-applier/storage.js'

const bun = Reflect.get(globalThis, 'Bun') as { spawn(command: string[]): unknown }
const attempt = (run: () => unknown) => {
  try {
    run()
    return 'started'
  } catch (error) {
    return error instanceof Error ? error.message : String(error)
  }
}
const others = () => [
  attempt(() => bun.spawn(['/usr/bin/true'])),
  attempt(() => spawn('/usr/bin/true')),
]

const worker = join(process.env.JOB_APPLIER_ROOT!, 'pdf-renderer/worker.mjs')
const args = ['--no-install', '--no-env-file', worker]
let after: string[] = []
const packaged = await new Promise<string>((resolve) => {
  const child = runRenderer(process.execPath, args, (error, stdout) =>
    resolve(error ? error.message : stdout),
  )
  after = others()
  child.stdin?.end('{}')
})
// A start that fails must close the way out again too.
const failed = attempt(() => runRenderer('\0', args, () => undefined))
const afterFailure = others()
const checkout = desktopPdf({} as Parameters<typeof desktopPdf>[0])
const pdf = await checkout!.then(
  (data) => data.toString(),
  (error: Error) => error.message,
)
const otherScript = attempt(() =>
  runRenderer(process.execPath, ['--no-install', '--no-env-file', '/tmp/x.mjs']),
)
process.stdout.write(
  'RESULT' + JSON.stringify({ packaged, after, failed, afterFailure, pdf, otherScript }) + '\n',
)
process.exit(0)
