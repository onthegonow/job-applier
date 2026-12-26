import { test } from 'node:test'
import assert from 'node:assert/strict'
import { codexTurn } from '../packages/functions/src/job-applier/codex-client.js'
import { jobApplierPaths } from '../packages/functions/src/job-applier/storage.js'
void test('a real Codex worker with an expired deadline closes and reports timeout', async () => {
  await assert.rejects(
    codexTurn({
      name: 'timeout smoke',
      root: jobApplierPaths().root,
      mailOnly: true,
      requestId: crypto.randomUUID(),
      signal: new AbortController().signal,
      ready: async () => {},
      prompt: 'Return JSON only',
      timeoutMs: 1,
    }),
    /timeout/,
  )
})
