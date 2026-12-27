import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { adoptBindingFile, readBinding } from '../packages/functions/src/job-applier/lead-feed.js'
import { assistantServer } from '../packages/functions/test/providers/assistant-server.test.js'
import { lead } from './lead.js'

void test('the lead command binds, polls and acknowledges through the app, and only for that thread', async (t) => {
  const { db, stop, close } = await assistantServer()
  t.after(close)
  const [a, b] = [randomUUID(), randomUUID()]
  await db
    .insertInto('jobApplierEvents')
    .values({ sequence: 7, eventKey: 'one', kind: 'workflow', summary: 'x', occurredAt: 1 })
    .execute()
  const run = async (args: string[], thread = a) =>
    (await lead(args, thread)) as { events: { sequence: number }[]; mainThread: { state: string } }
  assert.match(String(await run([])), /Which agent thread/)
  await run(['bind', a, 'hb'])
  assert.equal((await run([])).mainThread.state, 'waiting')
  await assert.rejects(run(['poll'], b), /not the designated/)
  await assert.rejects(run(['ack', '7']), /last delivered/)
  assert.equal((await run(['poll'])).events[0].sequence, 7)
  await assert.rejects(run(['ack', '8']), /last delivered/)
  // The next thread goes on where the last one stopped.
  await run(['bind', b, 'hb2'])
  await assert.rejects(run(['ack', '7']), /not the designated/)
  assert.equal((await run(['poll'], b)).events[0].sequence, 7)
  await run(['ack', '7'], b)
  assert.deepEqual((await run(['poll'], b)).events, [])
  await stop()
  assert.match(String(await run([])), /not running/)
})

void test('the choice an earlier version kept in a file is taken over once, and the file stays', async (t) => {
  const { db, root, close } = await assistantServer()
  t.after(close)
  const file = join(root, 'local/lead/binding.json')
  const thread = randomUUID()
  const text = JSON.stringify({
    thread,
    cursor: 'c',
    automation: 'desktop-plugin',
    acknowledged: 3,
  })
  mkdirSync(join(file, '..'))
  writeFileSync(file, text)
  await adoptBindingFile(db)
  const { assistant, cursor, automation, wake, acknowledged } = (await readBinding(db))!
  assert.deepEqual(
    [assistant, cursor, automation, wake, acknowledged],
    ['claude', 'c', null, 'plugin', 3],
  )
  await db.updateTable('jobApplierMainThread').set({ thread: null, assistant: null }).execute()
  await adoptBindingFile(db)
  assert.equal(await readBinding(db), null, 'a release is not undone by the old file')
  assert.equal(readFileSync(file, 'utf8'), text)
})
