// `bun run flows`: runs the app's flows end to end on made-up data, with a stand-in assistant.
// See packages/functions/test/flows/README.md.
//   --flow <name>  only this flow. Repeat it for more
//   --list         print the flows and run nothing
//   --json         print one JSON result instead of lines
//   --keep         keep the temporary folders
//   --jobs <n>     how many run at once (default 4)
import { parseArgs } from 'node:util'
import { flows } from '../packages/functions/test/flows/index.js'
import { runFlows, stopFlows, type Result } from '../packages/functions/test/flows/runner.js'

const { values } = parseArgs({
  options: {
    flow: { type: 'string', multiple: true },
    list: { type: 'boolean', default: false },
    json: { type: 'boolean', default: false },
    keep: { type: 'boolean', default: false },
    jobs: { type: 'string', default: '4' },
  },
})
const say = (text: string) => void process.stdout.write(text + '\n')
const stop = (text: string): never => {
  process.stderr.write(text + '\n')
  process.exit(2)
}

const named = values.flow ?? []
const unknown = named.filter((name) => !flows.some((flow) => flow.name === name))
if (unknown.length)
  stop(
    `No flow is called ${unknown.join(', ')}. There are: ${flows.map((f) => f.name).join(', ')}.`,
  )
const chosen = named.length ? flows.filter(({ name }) => named.includes(name)) : flows
const jobs = Number(values.jobs)
if (!Number.isInteger(jobs) || jobs < 1) stop('--jobs takes a whole number from 1.')

const width = Math.max(...flows.map(({ name }) => name.length))
if (values.list) {
  const list = chosen.map(({ name, title }) => ({ name, title }))
  if (values.json) say(JSON.stringify(list, null, 2))
  else for (const { name, title } of list) say(`${name.padEnd(width)}  ${title}`)
  process.exit(0)
}

for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const)
  process.on(signal, () => void stopFlows().finally(() => process.exit(130)))

const show = ({ name, passed, seconds, reason, log, kept }: Result) => {
  say(`${name.padEnd(width)}  ${passed ? 'PASS' : 'FAIL'}  ${seconds.toFixed(1)}s`)
  // A comparison can print hundreds of lines. The log has them all.
  if (reason) {
    const lines = reason.split('\n').filter((line) => line.trim())
    for (const line of lines.slice(0, 12)) say(`  ${line}`)
    if (lines.length > 12) say(`  … ${lines.length - 12} more lines in the log`)
  }
  if (log) say(`  log: ${log}`)
  if (kept) say(`  kept: ${kept}`)
}
const started = Date.now()
const results = await runFlows(chosen, {
  jobs,
  keep: values.keep,
  tell: values.json ? () => {} : show,
})
const seconds = Math.round((Date.now() - started) / 100) / 10
const failed = results.filter(({ passed }) => !passed).length
const passed = results.length - failed
if (values.json) say(JSON.stringify({ passed, failed, seconds, flows: results }, null, 2))
else say(`${passed} passed, ${failed} failed, ${seconds.toFixed(1)}s`)
process.exit(failed ? 1 : 0)
