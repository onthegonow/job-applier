// Mail is written by strangers. Whatever it says, the turn that reads it has no tools to use.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { codexTurn } from '../../src/job-applier/codex-client.js'
import { standIn, turnInput } from '../lib/fixtures/stand-in-codex.js'

// Only a short list of item types is allowed, so one known tool and one new type stand for all.
for (const type of ['mcpToolCall', 'somethingNew']) {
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

void test('background Codex threads are archived on completion, resume and interruption', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'job-applier-thread-'))
  const binary = join(root, 'fake-codex')
  const original = process.env.JOB_APPLIER_CODEX_BIN
  t.after(() => {
    if (original === undefined) delete process.env.JOB_APPLIER_CODEX_BIN
    else process.env.JOB_APPLIER_CODEX_BIN = original
    rmSync(root, { recursive: true, force: true })
  })
  const threadId = crypto.randomUUID()
  writeFileSync(
    binary,
    `#!${process.execPath} --no-env-file
const fs=require('node:fs')
if(process.argv[2]==='archive'){
 fs.appendFileSync('history',process.argv[3]+'\\n')
 process.exit(0)
}
let archived=true
const thread={id:'${threadId}'},turn={id:'test',status:'completed'}
const emit=m=>console.log(JSON.stringify(m))
require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
 const {id,method}=JSON.parse(line)
 if(!id)return
 if(method==='thread/resume'&&archived)return emit({id,error:{message:'session '+thread.id+' is archived.'}})
 if(method==='thread/unarchive')archived=false
 emit({id,result:{thread,turn,data:[]}})
 if(method==='turn/start'){
 emit({method:'item/completed',params:{threadId:thread.id,turnId:turn.id,item:{type:'agentMessage',text:'{"ok":true}'}}})
 emit({method:'turn/completed',params:{threadId:thread.id,turn}})
 }
})
`,
    { mode: 0o700 },
  )
  process.env.JOB_APPLIER_CODEX_BIN = binary
  const input = {
    root,
    name: 'Synthetic',
    requestId: crypto.randomUUID(),
    signal: new AbortController().signal,
    ready: async () => {},
    prompt: 'test',
  }
  assert.deepEqual(await codexTurn(input), { ok: true })
  assert.deepEqual(await codexTurn({ ...input, threadId }), { ok: true })
  const control = new AbortController()
  await assert.rejects(
    codexTurn({ ...input, signal: control.signal, ready: async () => control.abort() }),
    /interrupted/,
  )
  assert.deepEqual(readFileSync(join(root, 'history'), 'utf8').trim().split('\n'), [
    threadId,
    threadId,
    threadId,
  ])
})
