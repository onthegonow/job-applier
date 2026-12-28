import { $, Glob } from 'bun'
import { dirname, join, relative, resolve } from 'node:path'
import { mainThreadGuide } from '../integrations/main-thread.ts'
import { carriedFiles } from '../packages/functions/src/providers/adapters/plugin-files.ts'

const base = resolve('.deploy/standalone')
const target = join(base, 'root-dist/pdf-renderer')
const dependencies = ['pdfkit', 'pdfjs-dist', 'playwright-core', '@napi-rs/canvas']
const root = resolve('node_modules')
const copied = new Set()

// Preserve the installed versions and runtime assets, including native canvas.
// Follow nested dependencies separately so only the renderer's packages ship.
async function include(name, parent, optional = false) {
  let src = join(parent, 'node_modules', name)
  while (!(await Bun.file(join(src, 'package.json')).exists())) {
    if (parent === process.cwd()) {
      if (optional) return
      throw new Error('Missing PDF dependency ' + name)
    }
    parent = dirname(parent)
    src = join(parent, 'node_modules', name)
  }
  if (copied.has(src)) return
  copied.add(src)
  const pkg = await Bun.file(join(src, 'package.json')).json()
  const dest = join(target, 'node_modules', relative(root, src))
  await $`mkdir -p ${dest}`
  const files = [...new Glob('*').scanSync({ cwd: src, onlyFiles: false, dot: true })]
    .filter((file) => file !== 'node_modules')
    .map((file) => join(src, file))
  await $`cp -R ${files} ${dest}/`
  for (const dep of Object.keys(pkg.dependencies ?? {})) await include(dep, src)
  for (const dep of Object.keys(pkg.optionalDependencies ?? {})) await include(dep, src, true)
}

// Pikku scans for a bundle and can pick the previous root-dist as its input.
await $`rm -rf ${join(base, 'root-dist')}`
await $`bunx --bun pikku deploy plan -p standalone`
await $`bun scripts/hide-build-paths.mjs`
// The app and its plugins run this program as Bun (BUN_BE_BUN). One compiled ahead of time cannot be.
await $`PIKKU_COMPILE_AOT=0 bunx --bun pikku deploy apply -p standalone --runtime bun --from-plan`
if (!(await Bun.file(join(base, 'root-dist/root')).exists()))
  throw new Error('Missing standalone executable')
await $`bun build scripts/lead.ts --target=bun --outfile ${join(base, 'root-dist/lead.mjs')}`
await $`cp INBOX-WORKFLOW.md ${join(base, 'root-dist/')}`
// The assistants' plugins. The executable finds them beside itself. See assistantTools().
for (const file of carriedFiles) await Bun.write(join(base, 'root-dist', file), Bun.file(file))
await Bun.write(
  join(base, 'root-dist/AGENTS.md'),
  'On first launch run bun lead.mjs status with JOB_APPLIER_ROOT set. Ask which agent thread should be designated as the Job Applier Lead and follow INBOX-WORKFLOW.md. Use bun lead.mjs instead of bun run lead.\n\n# Run the app from the main thread\n\n' +
    mainThreadGuide(),
)
// macOS renders PDFs with its own WebKit and PDFKit. See mac-pdf.ts.
if (process.platform !== 'darwin') {
  const external = dependencies.map((name) => '--external=' + name)
  await $`bun build packages/functions/src/job-applier/pdf-renderer.ts --target=bun --outfile ${join(target, 'worker.mjs')} ${external}`
  for (const name of dependencies) await include(name, process.cwd())
}
// Recreate the archive so removed dependencies cannot survive a previous build.
await $`rm -f root-dist.zip && zip -1qr root-dist.zip root-dist`.cwd(base)
