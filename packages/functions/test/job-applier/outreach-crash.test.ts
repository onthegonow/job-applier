// Runs the real server and workflow store, kills it with SIGKILL while a message is being sent,
// and restarts it on the same data. A stand-in assistant records every press of Send.
import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { syntheticDatabase, syntheticFiles } from '../lib/fixtures/synthetic.js'

const account = 'https://www.linkedin.com/in/synthetic-me/'
const person = (name: string) => `https://www.linkedin.com/in/${name}/`
const lead = (name: string, state = 'draft', more: object = {}) => ({
  id: person(name),
  name,
  role: 'Recruiter',
  mutuals: null,
  connection: 'connected',
  text: 'Hello ' + name,
  state,
  revision: crypto.randomUUID(),
  ...more,
})
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

// `mode` names the moment the assistant stops answering. Files are its only output.
const assistant = `#!/usr/bin/env node
const fs=require('node:fs')
if(process.argv[2]==='archive')process.exit(0)
const mode=fs.readFileSync('mode','utf8')
const log=(name,line)=>fs.appendFileSync(name,line+'\\n')
const thread={id:'00000000-0000-4000-8000-0000000000aa'},turn={id:'t',status:'completed'}
const emit=m=>console.log(JSON.stringify(m))
const waiting=new Map();let call=1000
const checkpoint=args=>new Promise(done=>{
 waiting.set(++call,done)
 emit({id:call,method:'item/tool/call',params:{threadId:thread.id,turnId:turn.id,tool:'outreach_checkpoint',arguments:args}})
})
const stop=at=>{if(mode===at){log('stopped',at);return new Promise(()=>{})}}
const finish=text=>{
 emit({method:'item/completed',params:{threadId:thread.id,turnId:turn.id,item:{type:'agentMessage',text}}})
 emit({method:'turn/completed',params:{threadId:thread.id,turn}})
}
async function send(prompt){
 const [target]=JSON.parse(prompt.slice(prompt.lastIndexOf('Targets ')+8))
 const base={revision:target.revision,profile:target.id,account:target.account,entry:'first-degree-chat',relationship:'first'}
 log('turns',target.id)
 await stop('opened')
 const claim=await checkpoint({...base,action:'claim',surface:'direct-chat'})
 await stop('claimed')
 if(!claim.text)return finish('{}')
 const ok=await checkpoint({...base,action:'verify',surface:'direct-chat',observedText:claim.text})
 await stop('verified')
 if(!ok.sendAllowed)return finish('{}')
 log('sends',target.id+' '+claim.text)
 await stop('sent')
 await checkpoint({...base,action:'sent',surface:'sent-chat'})
 finish('{}')
}
require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
 const {id,method,params,result}=JSON.parse(line)
 if(!method){const done=waiting.get(id);if(done)done(JSON.parse(result.contentItems[0].text));return}
 if(!id)return
 emit({id,result:{thread,turn}})
 if(method!=='turn/start')return
 const prompt=params.input[0].text
 if(prompt.includes('Only process supplied recipients'))return void send(prompt)
 log('searches',mode)
 finish(mode==='badsearch'?'not json':JSON.stringify({account:'${account}',leads:[]}))
})
`

type Rows = {
  leads: { profile: string; state: string }[]
  runs: { workflow_run_id: string; status: string }[]
  steps: { step_name: string; status: string; error: string | null }[]
}
async function app(t: TestContext, boards: object, mode = 'normal') {
  const root = mkdtempSync(join(tmpdir(), 'job-applier-outreach-crash-'))
  syntheticFiles(root)
  const binary = join(root, 'assistant')
  writeFileSync(binary, assistant, { mode: 0o700 })
  writeFileSync(join(root, 'local/outreach/queue.json'), JSON.stringify({ boards, deadline: 1 }))
  const file = join(root, 'data/pikku.db')
  const db = await syntheticDatabase(file, root)
  // Leave only outreach to do, on applications that were submitted.
  db.exec(`pragma busy_timeout=10000;
    delete from job_applier_codex_runs; delete from workflow_step; delete from workflow_runs;
    delete from job_applier_inbox; delete from job_applier_catalog_sync;
    update job_applier_companies set research_due=null;
    update job_applier_applications set data_json=json_set(data_json,'$.applied','2026-01-01','$.status','Applied');`)
  let child: ChildProcess | undefined
  let origin = ''
  let output = ''
  const setMode = (next: string) => writeFileSync(join(root, 'mode'), next)
  const kill = async () => {
    if (!child || child.exitCode !== null || child.signalCode !== null) return
    const gone = new Promise((resolve) => child!.once('exit', resolve))
    child.kill('SIGKILL')
    await gone
  }
  const start = async (next: string) => {
    setMode(next)
    output = ''
    child = spawn(
      process.execPath,
      ['--no-env-file', join(import.meta.dirname, '../lib/fixtures/outreach-server.ts'), binary],
      {
        cwd: root,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: {
          HOME: root,
          PATH: process.env.PATH,
          TMPDIR: process.env.TMPDIR,
          JOB_APPLIER_ROOT: root,
          PIKKU_DATA_DIR: join(root, 'data'),
          PIKKU_DATABASE_FILE: file,
          BETTER_AUTH_SECRET: 'synthetic-secret-for-tests-only-00000000',
          JOB_APPLIER_CODEX_BIN: binary,
        },
      },
    )
    child.stdout!.on('data', (chunk) => (output += chunk))
    child.stderr!.on('data', (chunk) => (output += chunk))
    for (let i = 0; i < 300 && !/READY \d+/.test(output) && child.exitCode === null; i++)
      await pause(100)
    const port = /READY (\d+)/.exec(output)?.[1]
    assert.ok(port, output)
    origin = 'http://127.0.0.1:' + port
  }
  t.after(async () => {
    await kill()
    db.close()
    rmSync(root, { recursive: true, force: true })
  })
  const lines = (name: string) =>
    existsSync(join(root, name)) ? readFileSync(join(root, name), 'utf8').trim().split('\n') : []
  const until = async (what: string, check: () => boolean, seconds = 60) => {
    for (let i = 0; i < seconds * 5; i++) {
      if (check()) return
      await pause(200)
    }
    assert.fail('Timed out: ' + what + '\n' + JSON.stringify(rows()) + '\n' + output.slice(-3000))
  }
  const rows = (): Rows => ({
    leads: db
      .query<{ profile: string; state: string }, []>(
        'select profile,state from job_applier_outreach_leads order by profile',
      )
      .all(),
    runs: db
      .query<{ workflow_run_id: string; status: string }, []>(
        `select workflow_run_id,status from workflow_runs where workflow='linkedinOutreach' order by created_at`,
      )
      .all(),
    steps: db
      .query<{ step_name: string; status: string; error: string | null }, []>(
        `select step_name,status,error from workflow_step order by created_at`,
      )
      .all(),
  })
  await start(mode)
  return {
    db,
    rows,
    lines,
    kill,
    /** Run the five-minute schedule now. */
    check: () => void child?.kill('SIGUSR2'),
    start,
    until,
    state: (name: string) => rows().leads.find((l) => l.profile === person(name))?.state,
    browser: () =>
      db
        .query<{ browser_run: string | null }, []>(
          'select browser_run from job_applier_outreach_state',
        )
        .get()!.browser_run,
    failures: () =>
      db.query(`select event_key from job_applier_events where kind='outreachFailure'`).all(),
    async post(body: object) {
      const response = await fetch(origin + '/editor/outreach', {
        method: 'POST',
        headers: { Origin: origin, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
      const view = (await response.json()) as { leads: ReturnType<typeof lead>[]; busy: boolean }
      assert.equal(response.status, 200, JSON.stringify(view) + output.slice(-2000))
      return view
    },
    /** What a dead process leaves held lapses by itself after a minute. This saves the wait. */
    lapse() {
      db.exec(`update workflow_step set lease_expires_at=1 where lease_expires_at is not null;
        update pikku_lease set expires_at=1;`)
    },
  }
}
const approval = (jobId: string, l: ReturnType<typeof lead>) => ({
  jobId,
  action: 'approve',
  id: l.id,
  revision: l.revision,
  text: l.text,
})

for (const [moment, sends, ends] of [
  ['opened', 0, 'blocked'],
  ['claimed', 0, 'uncertain'],
  ['verified', 0, 'uncertain'],
  ['sent', 1, 'uncertain'],
] as const)
  void test(
    `killed once the message is ${moment}: never sent again`,
    { timeout: 240_000 },
    async (t) => {
      const a = lead('alex')
      const server = await app(t, { '42': { account, leads: [a] } }, moment)
      await server.post(approval('42', a))
      await server.until('stop at ' + moment, () => server.lines('stopped').length === 1)
      assert.equal(server.state('alex'), moment === 'opened' ? 'queued' : 'sending')
      await server.kill()
      if (moment !== 'sent') server.lapse() // The last case waits for the real expiry.
      await server.start('normal')
      await server.until('settled', () => server.rows().runs[0].status === 'failed', 150)
      // Pikku fails the run without reaching the workflow's catch. The next check settles it.
      await server.until('checked', () => {
        server.check()
        return server.state('alex') === ends && server.browser() === null
      })
      const step = server.rows().steps.find((s) => s.step_name.startsWith('Send approved'))
      assert.equal(step?.status, 'failed')
      // A second restart and check still find nothing to repeat.
      await server.kill()
      server.lapse()
      await server.start('normal')
      server.check()
      await pause(8000)
      assert.equal(server.lines('turns').length, 1)
      assert.equal(server.lines('sends').length, sends)
      assert.equal(server.state('alex'), ends)
      if (ends === 'uncertain') {
        const view = await server.post({ jobId: '42', action: 'read' })
        assert.equal(view.leads[0].state, 'uncertain')
      }
    },
  )

void test(
  'two approvals share one browser session and each is sent once',
  { timeout: 120_000 },
  async (t) => {
    const a = lead('alex')
    const b = lead('blake')
    const server = await app(t, {
      '42': { account, leads: [a] },
      '43': { account, leads: [b] },
    })
    await Promise.all([server.post(approval('42', a)), server.post(approval('43', b))])
    await server.until(
      'both runs end',
      () =>
        server.rows().runs.length === 2 &&
        server.rows().runs.every((r) => r.status === 'completed'),
    )
    assert.deepEqual(server.lines('sends').sort(), [
      person('alex') + ' Hello alex',
      person('blake') + ' Hello blake',
    ])
    assert.deepEqual([server.state('alex'), server.state('blake')], ['sent', 'sent'])
    assert.equal(server.browser(), null)
  },
)

void test('a failed search shows as failed', { timeout: 120_000 }, async (t) => {
  const server = await app(t, { '42': { account, leads: [lead('alex')] } }, 'badsearch')
  assert.equal((await server.post({ jobId: '42', action: 'find' })).busy, true)
  await server.until('the run fails', () => server.rows().runs[0]?.status === 'failed')
  const view = (await server.post({ jobId: '42', action: 'read' })) as object
  assert.deepEqual({ ...view, leads: 0 }, { ...view, leads: 0, busy: false, error: 'response' })
  assert.equal(server.failures().length, 1)
  assert.equal(server.browser(), null)
})

void test(
  'a run from before the update finishes and its approval is sent once',
  { timeout: 150_000 },
  async (t) => {
    const a = lead('alex', 'queued')
    const server = await app(t, { '42': { account, leads: [a] } })
    await server.kill()
    // The graph the previous version saved for an approval.
    const rpc = (nodeId: string, next?: string) => ({
      nodeId,
      stepName: 'Verify recipients and process pending work',
      rpcName: 'runOutreachBatch',
      inputExpr: ['data'],
      options: { retries: 0 },
      next,
    })
    server.db
      .query(
        `insert into workflow_versions(workflow_name,graph_hash,graph,source) values('linkedinOutreach','before',?,'dsl')`,
      )
      .run(
        JSON.stringify({
          name: 'linkedinOutreach',
          pikkuFuncId: 'linkedinOutreach',
          source: 'dsl',
          graphHash: 'before',
          entryNodeIds: ['step'],
          nodes: { step: rpc('step') },
        }),
      )
    server.db.exec(
      `insert into workflow_runs(workflow_run_id,workflow,status,input,graph_hash,wire) values('old','linkedinOutreach','running','{"mode":"send"}','before','{}');
       update workflow_runs set updated_at=1`,
    )
    await server.start('normal')
    await server.until('sent', () => server.state('alex') === 'sent', 90)
    assert.deepEqual(server.lines('sends'), [person('alex') + ' Hello alex'])
    const old = server.rows().runs.find((r) => r.workflow_run_id === 'old')
    assert.equal(old?.status, 'completed')
  },
)
