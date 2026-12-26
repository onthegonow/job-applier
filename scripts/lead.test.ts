import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { lead } from './lead'
void test('setup, failure recovery, replay, and reassignment preserve the installation cursor', async (t) => {
  const folder = mkdtempSync(join(tmpdir(), 'lead-'))
  t.after(() => rmSync(folder, { recursive: true, force: true }))
  const a = randomUUID(),
    b = randomUUID()
  let session = '',
    acked = false
  const request = async (_url: unknown, init: RequestInit) => {
    const body = JSON.parse(String(init.body))
    if (!session) session = body.session
    assert.equal(body.session, session)
    if (body.ack === 7) acked = true
    return Response.json({ events: acked ? [] : [{ sequence: 7 }] })
  }
  const run = (args: string[], thread = a) => lead(args, thread, folder, request as typeof fetch)
  assert.match(String(await run([])), /Which agent thread/)
  await run(['bind', a, 'hb'])
  await assert.rejects(run(['poll'], b))
  await assert.rejects(run(['ack', '7']))
  await assert.rejects(
    lead(['poll'], a, folder, (async () => new Response('', { status: 503 })) as typeof fetch),
  )
  assert.deepEqual(await run(['poll']), { events: [{ sequence: 7 }] })
  await assert.rejects(run(['ack', '8']))
  await run(['bind', b, 'hb2'])
  await assert.rejects(run(['ack', '7']))
  assert.deepEqual(await run(['poll'], b), { events: [{ sequence: 7 }] })
  await run(['ack', '7'], b)
  assert.deepEqual(await run(['poll'], b), { events: [] })
})
