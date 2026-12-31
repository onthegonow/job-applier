import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { pikkuScenarioStep } from '#pikku/scenarios'
import release from '../../../../release/settings.json' with { type: 'json' }
import { file, page, put, runFolder } from '../lib/fixtures/flows/calls.js'

const address = release.updateOrigin + '/v1/bug-reports'
/** Every line the details may have. Names and codes from the app’s own source, and times. */
const allowed = [
  /^Job Applier: \d+\.\d+\.\d+$/,
  /^macOS: (?:[\d.]+|unknown)$/,
  /^Assistant: [a-z]+(?:, [a-z_]+){0,2}$/,
  /^Recent failures:$/,
  /^ {2}\d{4}-\d\d-\d\dT[\d:.]+Z \w+ \/ \w+ \/ \w+$/,
  /^Error log:$/,
  /^(?:ERROR|WARN|STACK)(?: [A-Z]\w+)*$/,
  /^ {2}at [\w$.<>]+:\d+:\d+$/,
]
type Sent = { url: string; method: string; body: string }
/** What the app sent out, and nothing else can. */
const sent = () =>
  (file('app/sent.log') ?? '')
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as Sent)

export const bugReportsAreReceived = pikkuScenarioStep<void, { address: string }>({
  name: 'bugReportsAreReceived',
  description: 'the address for bug reports answers',
  default: async () => {
    put('app/replies.json', JSON.stringify({ [address]: { received: true } }))
    return { address }
  },
})

export type BugDetails = { details: string }

export const readsTheBugDetails = pikkuScenarioStep<void, BugDetails>({
  name: 'readsTheBugDetails',
  description: 'reads the details, which hold nothing private, before anything is sent',
  virtualUser: true,
  default: async (_services, _data, { scenarioStep }) => {
    const { post } = page(scenarioStep)
    const { details } = await post('/editor/bug-report', {})
    assert.deepEqual(sent(), [], 'reading sends nothing')
    for (const line of details.split('\n'))
      assert.ok(
        allowed.some((shape) => shape.test(line)),
        `This line may not be in a report: ${line}`,
      )
    const { jobs } = await post('/editor/tracker', {})
    assert.ok(jobs.length, 'there is something private')
    const secrets = jobs.flatMap(({ id, company, title }) => [id, company, title])
    // A time or a place in the code can hold the digits of a short made-up job ID.
    const said = details.replace(/\d{4}-\d\d-\d\dT[\d:.]+Z|:\d+:\d+$/gm, '')
    for (const secret of [...secrets, runFolder()]) assert.ok(!said.includes(secret), secret)
    return { details }
  },
})

export const sendsTheReportOnce = pikkuScenarioStep<BugDetails, { reportId: string }>({
  name: 'sendsTheReportOnce',
  description: 'sends the report with the details, and it arrives once however often it is sent',
  virtualUser: true,
  default: async (_services, { details }, { scenarioStep }) => {
    const { post } = page(scenarioStep)
    const report = { reportId: randomUUID(), text: 'The list stopped', details }
    assert.deepEqual(await post('/editor/bug-report/send', report), { sent: true })
    // Pressing Send again, as when the first answer got lost.
    assert.deepEqual(await post('/editor/bug-report/send', report), { sent: true })
    const [{ url, method, body }, ...more] = sent()
    assert.deepEqual([url, method, more], [address, 'POST', []], 'it arrives once')
    const expected = { id: report.reportId, body: `The list stopped\n\n${details}` }
    assert.deepEqual(JSON.parse(body), expected, 'the ID and the text the person read')
    return { reportId: report.reportId }
  },
})

export const sendsAReportWithoutDetails = pikkuScenarioStep<void, { reportId: string }>({
  name: 'sendsAReportWithoutDetails',
  description: 'sends a report without the details, and only those words go',
  virtualUser: true,
  default: async (_services, _data, { scenarioStep }) => {
    const report = { reportId: randomUUID(), text: 'Only my words' }
    const answer = await page(scenarioStep).post('/editor/bug-report/send', report)
    assert.deepEqual(answer, { sent: true })
    assert.deepEqual(JSON.parse(sent()[1].body), { id: report.reportId, body: 'Only my words' })
    return { reportId: report.reportId }
  },
})
