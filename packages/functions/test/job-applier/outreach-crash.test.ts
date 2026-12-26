// Ends the app while a message is being sent, and starts it again on the same data. A stand-in
// assistant records every press of Send. `kill-restart.test.ts` does this once to the real server.
import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { sql } from 'kysely'
import { localApp, until } from '../lib/fixtures/local-app.js'

const account = 'https://www.linkedin.com/in/synthetic-me/'
const person = (name: string) => `https://www.linkedin.com/in/${name}/`
const lead = (name: string, state = 'draft') => ({
  id: person(name),
  name,
  role: 'Recruiter',
  mutuals: null,
  connection: 'connected',
  text: 'Hello ' + name,
  state,
  revision: crypto.randomUUID(),
})

// `mode` names the moment the assistant stops answering. Files are its only output.
const assistant = `const fs=require('node:fs')
if(process.argv[2]==='archive')process.exit(0)
const mode=fs.readFileSync('mode','utf8')
const log=(name,line)=>fs.appendFileSync(name,line+'\\n')
fs.appendFileSync('pids.log',process.pid+'\\n')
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

async function app(t: TestContext, boards: object, mode = 'normal') {
  const host = await localApp(t, { synthetic: true, assistant })
  const { root, db } = host
  writeFileSync(join(root, 'local/outreach/queue.json'), JSON.stringify({ boards, deadline: 1 }))
  // Outreach only goes to applications that were submitted.
  await sql`update job_applier_applications
    set data_json=json_set(data_json,'$.applied','2026-01-01','$.status','Applied')`.execute(db)
  const setMode = (next: string) => writeFileSync(join(root, 'mode'), next)
  setMode(mode)
  await host.start()
  return {
    ...host,
    setMode,
    /** Runs the five-minute schedule now. */
    check: () => host.schedule('monitorOutreach'),
    /** The 15 seconds in which an approval can still be cancelled have passed. */
    windowPassed: () =>
      sql`update job_applier_outreach_leads set approved_at=approved_at-15000`.execute(db),
    runs: async () =>
      db
        .selectFrom('workflowRuns')
        .select(['workflowRunId', 'status'])
        .where('workflow', '=', 'linkedinOutreach')
        .orderBy('createdAt')
        .execute(),
    state: async (name: string) =>
      (
        await db
          .selectFrom('jobApplierOutreachLeads')
          .select('state')
          .where('profile', '=', person(name))
          .executeTakeFirst()
      )?.state,
    browser: async () =>
      (await db.selectFrom('jobApplierOutreachState').select('browserRun').executeTakeFirst())
        ?.browserRun,
    outreach: (body: object) => host.post('/editor/outreach', body),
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
  void test(`killed once the message is ${moment}: never sent again`, async (t) => {
    const a = lead('alex')
    const host = await app(t, { '42': { account, leads: [a] } }, moment)
    await host.outreach(approval('42', a))
    await host.windowPassed()
    await until('stop at ' + moment, () => host.log('stopped').length)
    assert.equal(await host.state('alex'), moment === 'opened' ? 'queued' : 'sending')
    await host.kill()
    host.setMode('normal')
    await host.start()
    await until('the lost run', async () => (await host.runs())[0].status === 'failed')
    const step = await host.db
      .selectFrom('workflowStep')
      .select('status')
      .where('stepName', 'like', 'Send approved%')
      .executeTakeFirst()
    assert.equal(step?.status, 'failed')
    // Pikku fails the run without reaching the workflow's catch. The next check settles it.
    const settled = async () =>
      (await host.runs()).every((run) => run.status !== 'running') && !(await host.browser())
    await host.check()
    await until('the check', async () => (await host.runs()).length === 2 && settled())
    assert.equal(await host.state('alex'), ends)
    // A second restart and check still find nothing to repeat.
    await host.kill()
    await host.start()
    await host.check()
    await until('the second check', settled)
    assert.equal(host.log('turns').length, 1)
    assert.equal(host.log('sends').length, sends)
    assert.equal(await host.state('alex'), ends)
    if (ends === 'uncertain') {
      const view = await host.outreach({ jobId: '42', action: 'read' })
      assert.equal(view.leads[0].state, 'uncertain')
    }
  })

void test('two approvals share one browser session and each is sent once', async (t) => {
  const a = lead('alex')
  const b = lead('blake')
  const host = await app(t, {
    '42': { account, leads: [a] },
    '43': { account, leads: [b] },
  })
  await Promise.all([host.outreach(approval('42', a)), host.outreach(approval('43', b))])
  assert.deepEqual(host.log('turns'), [])
  await host.windowPassed()
  await until('both runs', async () => {
    const all = await host.runs()
    return all.length === 2 && all.every((run) => run.status === 'completed')
  })
  assert.deepEqual(host.log('sends').sort(), [
    person('alex') + ' Hello alex',
    person('blake') + ' Hello blake',
  ])
  assert.deepEqual([await host.state('alex'), await host.state('blake')], ['sent', 'sent'])
  assert.equal(await host.browser(), null)
})

void test('a failed search shows as failed', async (t) => {
  const host = await app(t, { '42': { account, leads: [lead('alex')] } }, 'badsearch')
  assert.equal((await host.outreach({ jobId: '42', action: 'find' })).busy, true)
  await until('the failure', async () => (await host.runs())[0]?.status === 'failed')
  const view = (await host.outreach({ jobId: '42', action: 'read' })) as object
  assert.deepEqual({ ...view, leads: 0 }, { ...view, leads: 0, busy: false, error: 'response' })
  const failures = await host.db
    .selectFrom('jobApplierEvents')
    .select('eventKey')
    .where('kind', '=', 'outreachFailure')
    .execute()
  assert.equal(failures.length, 1)
  assert.equal(await host.browser(), null)
})

void test('a run from before the update finishes and its approval is sent once', async (t) => {
  const host = await app(t, { '42': { account, leads: [lead('alex', 'queued')] } })
  await host.kill()
  // The graph the previous version saved for an approval.
  const graph = {
    name: 'linkedinOutreach',
    pikkuFuncId: 'linkedinOutreach',
    source: 'dsl',
    graphHash: 'before',
    entryNodeIds: ['step'],
    nodes: {
      step: {
        nodeId: 'step',
        stepName: 'Verify recipients and process pending work',
        rpcName: 'runOutreachBatch',
        inputExpr: ['data'],
        options: { retries: 0 },
      },
    },
  }
  await sql`insert into workflow_versions(workflow_name,graph_hash,graph,source)
    values('linkedinOutreach','before',${JSON.stringify(graph)},'dsl')`.execute(host.db)
  await sql`insert into workflow_runs(workflow_run_id,workflow,status,input,graph_hash,wire,updated_at)
    values('old','linkedinOutreach','running','{"mode":"send"}','before','{}',1)`.execute(host.db)
  await host.start()
  await until('the message', async () => (await host.state('alex')) === 'sent')
  assert.deepEqual(host.log('sends'), [person('alex') + ' Hello alex'])
  await until('the old run', async () =>
    (await host.runs()).some((r) => r.workflowRunId === 'old' && r.status === 'completed'),
  )
})
