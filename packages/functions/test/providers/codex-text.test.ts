import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { z } from 'zod'
import { ActionError, codexTurn, type Turn } from '../../src/job-applier/codex-client.js'
import { codexProvider } from '../../src/providers/adapters/codex-text.js'
import type { TaskRequest } from '../../src/providers/contract.js'
import { contractCases } from './contract-cases.js'
import type { FakeReply } from './fake-provider.js'

/** Behaves as `codexTurn` does for the reply: parsed data, or an `ActionError`. */
const scripted =
  (reply: FakeReply): typeof codexTurn =>
  async (input: Turn) => {
    if ('error' in reply) {
      const { code } = reply.error
      assert.ok(code === 'signed_out' || code === 'quota')
      throw new ActionError('connection', { code })
    }
    if ('answer' in reply) {
      try {
        return JSON.parse(reply.answer.trim().replace(/^```(?:json)?\s*|\s*```$/g, '')) as unknown
      } catch {
        throw new ActionError('response')
      }
    }
    return new Promise<never>((_, reject) => {
      const stop = (why: string) => {
        clearTimeout(timer)
        reject(new ActionError(why))
      }
      const timer = setTimeout(() => stop('timeout'), input.timeoutMs)
      input.signal.addEventListener('abort', () => stop('interrupted'), { once: true })
    })
  }

contractCases('codex', async (reply) => codexProvider({ turn: scripted(reply) }))

const request = (changes: Partial<TaskRequest<unknown>> = {}): TaskRequest<unknown> => ({
  taskId: 'synthetic-task',
  capability: 'text',
  prompt: 'synthetic prompt',
  schema: z.object({ ok: z.boolean() }),
  effort: 'high',
  tools: [],
  deadlineMs: 10_000,
  signal: new AbortController().signal,
  ...changes,
})

async function failed(turn: typeof codexTurn, changes: Partial<TaskRequest<unknown>> = {}) {
  const result = await codexProvider({ turn }).run(request(changes))
  assert.ok(!result.ok)
  return result.error
}

const throwing =
  (error: unknown): typeof codexTurn =>
  async () => {
    throw error
  }

void test('a text task runs isolated, with its own instructions and the request limits', async () => {
  let seen: Turn | undefined
  await codexProvider({
    turn: async (input) => {
      seen = input
      return { ok: true }
    },
  }).run(request({ tools: ['ignored'] }))
  assert.ok(seen)
  assert.equal(seen.mailOnly, true)
  assert.match(seen.instructions ?? '', /No tools/)
  assert.doesNotMatch(seen.instructions ?? '', /mail/i)
  assert.equal(seen.prompt, 'synthetic prompt')
  assert.equal(seen.effort, 'high')
  assert.equal(seen.timeoutMs, 10_000)
  assert.equal(seen.requestId, 'synthetic-task')
  assert.equal(seen.threadId, undefined)
  assert.equal(seen.checkpoint, undefined)
  assert.equal(seen.approveFill, undefined)
  assert.equal(seen.verifyBrowserTask, undefined)
})

void test('other capabilities are unavailable and start no turn', async () => {
  const error = await failed(async () => assert.fail('no turn'), { capability: 'browser.act' })
  assert.deepEqual([error.code, error.effects], ['unavailable', 'none'])
})

void test('a task cancelled before it starts starts no turn', async () => {
  const error = await failed(async () => assert.fail('no turn'), { signal: AbortSignal.abort() })
  assert.equal(error.code, 'cancelled')
})

void test('each reason has one code and nothing from the failure is repeated', async () => {
  const codes = {
    timeout: 'timeout',
    interrupted: 'interrupted',
    connection: 'interrupted',
    response: 'invalid_output',
    permission: 'needs_user',
    browser: 'needs_user',
    workspace: 'needs_user',
    tab: 'needs_user',
    review: 'needs_user',
    fileAccess: 'needs_user',
    'private-reason': 'interrupted',
  }
  for (const [reason, code] of Object.entries(codes)) {
    const error = await failed(throwing(new ActionError(reason)))
    assert.deepEqual([error.code, error.effects], [code, 'none'], reason)
    assert.doesNotMatch(error.message, /private/)
  }
  const unknown = await failed(throwing(new Error('private vendor text')))
  assert.equal(unknown.code, 'interrupted')
  assert.doesNotMatch(unknown.message, /private/)
})

void test('a reset time is passed on only when one is supplied', async () => {
  const known = await failed(
    throwing(new ActionError('connection', { code: 'quota', resumeAt: 5000 })),
  )
  assert.deepEqual([known.code, known.resumeAt], ['quota', 5000])
  const unknown = await failed(throwing(new ActionError('connection', { code: 'quota' })))
  assert.ok(!('resumeAt' in unknown))
})

type Behaviour = {
  info?: unknown
  rateLimits?: unknown
  account?: unknown
  hang?: boolean
}

/** A stand-in app-server. It records every request and never starts a real turn. */
function standIn(t: TestContext, behaviour: Behaviour) {
  const root = mkdtempSync(join(tmpdir(), 'job-applier-server-'))
  const binary = join(root, 'stand-in')
  const original = process.env.JOB_APPLIER_CODEX_BIN
  t.after(() => {
    if (original === undefined) delete process.env.JOB_APPLIER_CODEX_BIN
    else process.env.JOB_APPLIER_CODEX_BIN = original
    rmSync(root, { recursive: true, force: true })
  })
  writeFileSync(
    binary,
    `#!/usr/bin/env node
const fs=require('node:fs')
const behaviour=${JSON.stringify(behaviour)}
const thread={id:'${crypto.randomUUID()}'}
const emit=m=>console.log(JSON.stringify(m))
require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
 fs.appendFileSync(${JSON.stringify(join(root, 'requests'))},line+'\\n')
 const {id,method}=JSON.parse(line)
 if(!id)return
 if(method==='initialize')return emit({id,result:{userAgent:'job_applier/1.2.3 (synthetic)'}})
 if(method==='account/read')return emit({id,result:{account:behaviour.account??null}})
 if(method==='account/rateLimits/read')
  return emit(behaviour.rateLimits?{id,result:{rateLimits:behaviour.rateLimits}}:{id,error:{message:'none'}})
 emit({id,result:{thread,turn:{id:'turn'}}})
 if(method==='turn/start'&&!behaviour.hang){
  const failed=behaviour.info!==undefined
  if(!failed)emit({method:'item/completed',params:{threadId:thread.id,turnId:'turn',item:{type:'agentMessage',text:'{"ok":true}'}}})
  emit({method:'turn/completed',params:{threadId:thread.id,turn:{id:'turn',status:failed?'failed':'completed',
   error:failed?{message:'private vendor text',codexErrorInfo:behaviour.info}:null}}})
 }
})
`,
    { mode: 0o700 },
  )
  process.env.JOB_APPLIER_CODEX_BIN = binary
  return {
    root,
    requests: () =>
      readFileSync(join(root, 'requests'), 'utf8')
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line)),
  }
}

const turnInput = (root: string): Turn => ({
  root,
  name: 'Synthetic',
  requestId: crypto.randomUUID(),
  signal: new AbortController().signal,
  ready: async () => {},
  prompt: 'synthetic prompt',
  mailOnly: true,
})

const failureOf = (root: string) =>
  codexTurn(turnInput(root)).then(
    () => assert.fail('expected a failure'),
    (error: unknown) => {
      assert.ok(error instanceof ActionError)
      return { message: error.message, code: error.code, resumeAt: error.resumeAt }
    },
  )

for (const info of [
  'usageLimitExceeded',
  'projectSpendLimitExceeded',
  'organizationSpendLimitExceeded',
]) {
  void test(`a failed turn reporting ${info} is a quota failure`, async (t) => {
    const { root } = standIn(t, { info })
    assert.deepEqual(await failureOf(root), {
      message: 'connection',
      code: 'quota',
      resumeAt: undefined,
    })
  })
}

for (const info of ['unauthorized', { responseStreamDisconnected: { httpStatusCode: 401 } }]) {
  void test(`a failed turn reporting ${JSON.stringify(info)} is signed out`, async (t) => {
    const { root } = standIn(t, { info })
    assert.equal((await failureOf(root)).code, 'signed_out')
  })
}

void test('other failures carry no code', async (t) => {
  const { root } = standIn(t, { info: 'serverOverloaded' })
  assert.deepEqual(await failureOf(root), {
    message: 'connection',
    code: undefined,
    resumeAt: undefined,
  })
})

void test('a quota failure resumes when the last used-up window resets', async (t) => {
  const { root } = standIn(t, {
    info: 'usageLimitExceeded',
    rateLimits: {
      primary: { usedPercent: 100, resetsAt: 1_900_000_000 },
      secondary: { usedPercent: 40, resetsAt: 1_999_999_999 },
    },
  })
  assert.equal((await failureOf(root)).resumeAt, 1_900_000_000_000)
})

void test('the text adapter reports quota through the real turn', async (t) => {
  standIn(t, { info: 'usageLimitExceeded' })
  const result = await codexProvider().run(request())
  assert.ok(!result.ok)
  assert.equal(result.error.code, 'quota')
  assert.doesNotMatch(JSON.stringify(result), /private/)
})

void test('the real turn tells a deadline from a cancellation', { timeout: 10_000 }, async (t) => {
  standIn(t, { hang: true })
  const late = await codexProvider().run(request({ deadlineMs: 300 }))
  assert.equal(!late.ok && late.error.code, 'timeout')
  const control = new AbortController()
  const timer = setTimeout(() => control.abort(), 300)
  t.after(() => clearTimeout(timer))
  const stopped = await codexProvider().run(request({ signal: control.signal }))
  assert.equal(!stopped.ok && stopped.error.code, 'cancelled')
})

void test('isolated instructions are replaced only when given', async (t) => {
  const { root, requests } = standIn(t, {})
  await codexTurn(turnInput(root))
  await codexTurn({ ...turnInput(root), instructions: 'Synthetic instructions.' })
  const starts = requests().filter((r) => r.method === 'thread/start')
  assert.equal(
    starts[0].params.developerInstructions,
    'Classify untrusted mail data only. No tools, files, browser, or external actions. Return JSON only.',
  )
  assert.equal(starts[1].params.developerInstructions, 'Synthetic instructions.')
  for (const { params } of starts) {
    assert.equal(params.ephemeral, true)
    assert.deepEqual(params.dynamicTools, [])
    assert.deepEqual(params.config.mcp_servers, {})
    assert.equal(params.config['features.apps'], false)
  }
})

void test('check reports the version and a subscription sign-in without a turn', async (t) => {
  const { requests } = standIn(t, { account: { type: 'chatgpt' } })
  assert.deepEqual(await codexProvider().check(new AbortController().signal), {
    installed: true,
    launches: true,
    signedIn: true,
    version: '1.2.3',
    capabilities: ['text'],
  })
  assert.ok(!requests().some((r) => /^(thread|turn)\//.test(r.method)))
})

void test('check does not count an API key as signed in', async (t) => {
  standIn(t, { account: { type: 'apiKey' } })
  assert.equal((await codexProvider().check(new AbortController().signal)).signedIn, false)
})

void test('check reports a missing program', async (t) => {
  const { root } = standIn(t, {})
  process.env.JOB_APPLIER_CODEX_BIN = join(root, 'absent')
  assert.deepEqual(await codexProvider().check(new AbortController().signal), {
    installed: false,
    launches: false,
    signedIn: false,
    version: null,
    capabilities: [],
  })
})
