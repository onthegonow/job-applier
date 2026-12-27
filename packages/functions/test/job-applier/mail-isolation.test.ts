// Mail is written by strangers. Whatever it says, the turn that reads it has no tools to use.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { codexTurn } from '../../src/job-applier/codex-client.js'
import { standIn, turnInput } from '../lib/fixtures/stand-in-codex.js'

for (const type of [
  'mcpToolCall',
  'dynamicToolCall',
  'commandExecution',
  'fileChange',
  'webSearch',
  'imageGeneration',
  'somethingNew',
]) {
  void test(`a ${type} item stops the classification turn`, async (t) => {
    const { root, requests } = standIn(t, { item: { method: 'item/started', type } })
    await assert.rejects(codexTurn(turnInput(root)), { message: 'tool' })
    const stop = requests().find((r) => r.method === 'turn/interrupt')
    assert.equal(stop?.params.turnId, 'turn')
  })
}

for (const item of [
  { method: 'item/completed', type: 'mcpToolCall' },
  { method: 'item/started', type: 'mcpToolCall', early: true },
]) {
  void test(`a tool item is caught from ${item.method}${item.early ? ' before the turn is acknowledged' : ''}`, async (t) => {
    const { root } = standIn(t, { item })
    await assert.rejects(codexTurn(turnInput(root)), { message: 'tool' })
  })
}

void test('messages, reasoning, plans and compaction are not tool use', async (t) => {
  for (const type of ['userMessage', 'reasoning', 'plan', 'contextCompaction']) {
    const { root } = standIn(t, { item: { method: 'item/started', type } })
    assert.ok(await codexTurn(turnInput(root)), type)
  }
})

void test('a browser turn keeps its tools and may use them', async (t) => {
  const { root, requests } = standIn(t, { item: { method: 'item/started', type: 'mcpToolCall' } })
  await codexTurn({ ...turnInput(root), mailOnly: false })
  const { params } = requests().find((r) => r.method === 'thread/start')
  assert.equal(params.isolatedDynamicTools, undefined)
  assert.equal(params.environments, undefined)
  assert.equal(params.baseInstructions, undefined)
  assert.equal(params.dynamicTools.length, 2)
  assert.equal(params.config.mcp_servers['job-applier'].enabled, false)
})
