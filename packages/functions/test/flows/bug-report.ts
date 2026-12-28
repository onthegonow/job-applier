// “Report a bug”: the person reads the details, sends them, and nothing private goes along.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import release from '../../../../release/settings.json' with { type: 'json' }
import type { Flow } from './runner.js'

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

export const bugReport: Flow = {
  name: 'bug-report',
  title: 'A person reports a bug, and only what they read is sent',
  prepare: async ({ put }) =>
    void put('app/replies.json', JSON.stringify({ [address]: { received: true } })),
  async run({ api, file, folders, step }) {
    type Sent = { url: string; method: string; body: string }
    const sent = () =>
      (file('app/sent.log') ?? '')
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line) as Sent)

    const details = await step('read the details', async () => {
      const draft = await api.post('/editor/bug-report', {})
      assert.deepEqual(sent(), [], 'reading sends nothing')
      for (const line of draft.details.split('\n'))
        assert.ok(
          allowed.some((shape) => shape.test(line)),
          `This line may not be in a report: ${line}`,
        )
      const { jobs } = await api.post('/editor/tracker', {})
      assert.ok(jobs.length, 'there is something private')
      const secrets = jobs.flatMap(({ id, company, title }) => [id, company, title])
      for (const secret of [...secrets, folders.base])
        assert.ok(!draft.details.includes(secret), secret)
      return draft.details
    })

    await step('send it with the details', async () => {
      const report = { reportId: randomUUID(), text: 'The list stopped', details }
      assert.deepEqual(await api.post('/editor/bug-report/send', report), { sent: true })
      // Pressing Send again, as when the first answer got lost.
      assert.deepEqual(await api.post('/editor/bug-report/send', report), { sent: true })
      const [{ url, method, body }, ...more] = sent()
      assert.deepEqual([url, method, more], [address, 'POST', []], 'it arrives once')
      const expected = { id: report.reportId, body: `The list stopped\n\n${details}` }
      assert.deepEqual(JSON.parse(body), expected, 'the ID and the text the person read')
    })

    await step('send one without the details', async () => {
      const report = { reportId: randomUUID(), text: 'Only my words' }
      assert.deepEqual(await api.post('/editor/bug-report/send', report), { sent: true })
      assert.deepEqual(JSON.parse(sent()[1].body), { id: report.reportId, body: 'Only my words' })
    })
  },
}
