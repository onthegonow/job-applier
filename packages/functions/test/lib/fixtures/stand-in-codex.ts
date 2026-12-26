// A stand-in for the Codex program. It records every request and never starts a real turn.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { TestContext } from 'node:test'
import type { Turn } from '../../../src/job-applier/codex-client.js'

type Behaviour = {
  /** `codexErrorInfo` of a failed turn. */
  info?: unknown
  rateLimits?: unknown
  account?: unknown
  requiresOpenaiAuth?: boolean
  confirmsIsolation?: boolean
  /** An extra item the turn reports, `early` meaning before it is acknowledged. */
  item?: { method: string; type: string; early?: boolean }
  answer?: string
  /** Connector results by tool name, for the host's own mail reads. */
  tools?: Record<string, unknown>
  hang?: boolean
  /** Answers nothing at all. */
  silent?: boolean
}

// Read once: a test that starts two stand-ins must not restore the first one's path.
const original = process.env.JOB_APPLIER_CODEX_BIN

export function standIn(t: TestContext, behaviour: Behaviour = {}) {
  const root = mkdtempSync(join(tmpdir(), 'job-applier-server-'))
  const binary = join(root, 'stand-in')
  t.after(() => {
    if (original === undefined) delete process.env.JOB_APPLIER_CODEX_BIN
    else process.env.JOB_APPLIER_CODEX_BIN = original
    rmSync(root, { recursive: true, force: true })
  })
  writeFileSync(
    binary,
    `#!/usr/bin/env node
const fs=require('node:fs')
if(process.argv[2]==='archive')process.exit(0)
const behaviour=${JSON.stringify(behaviour)}
const thread={id:'${crypto.randomUUID()}'}
const emit=m=>console.log(JSON.stringify(m))
require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
 fs.appendFileSync(${JSON.stringify(join(root, 'requests'))},line+'\\n')
 const {id,method,params}=JSON.parse(line)
 if(!id||behaviour.silent)return
 if(method==='initialize')return emit({id,result:{userAgent:'job_applier/1.2.3 (synthetic)'}})
 if(method==='account/read')return emit({id,result:{account:behaviour.account??null,requiresOpenaiAuth:behaviour.requiresOpenaiAuth??false}})
 if(method==='account/rateLimits/read')
  return emit(behaviour.rateLimits?{id,result:{rateLimits:behaviour.rateLimits}}:{id,error:{message:'none'}})
 if(method==='thread/start')
  return emit({id,result:{thread,isolatedDynamicTools:params.isolatedDynamicTools===true&&behaviour.confirmsIsolation!==false}})
 if(method==='mcpServerStatus/list')
  return emit({id,result:{data:[{name:params.serverName,tools:Object.fromEntries(Object.keys(behaviour.tools).map(k=>[k,{}]))}]}})
 if(method==='mcpServer/tool/call')return emit({id,result:{structuredContent:behaviour.tools[params.tool]}})
 const report=(method,item)=>emit({method,params:{threadId:thread.id,turnId:'turn',item}})
 const extra=behaviour.item
 if(method==='turn/start'&&extra?.early)report(extra.method,{type:extra.type})
 emit({id,result:{thread,turn:{id:'turn'}}})
 if(method!=='turn/start'||behaviour.hang)return
 if(extra&&!extra.early)report(extra.method,{type:extra.type})
 const failed=behaviour.info!==undefined
 if(!failed)report('item/completed',{type:'agentMessage',text:behaviour.answer??'{"ok":true}'})
 emit({method:'turn/completed',params:{threadId:thread.id,turn:{id:'turn',status:failed?'failed':'completed',
  error:failed?{message:'private vendor text',codexErrorInfo:behaviour.info}:null}}})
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

export const turnInput = (root: string): Turn => ({
  root,
  name: 'Synthetic',
  requestId: crypto.randomUUID(),
  signal: new AbortController().signal,
  ready: async () => {},
  prompt: 'synthetic prompt',
  mailOnly: true,
})

// One synthetic mailbox, as the host's own connector calls read it, and its classification.
export const window = {
  id: 'window',
  mailbox: 'person@example.com',
  start: 1_000_000,
  end: 2_000_000,
}
export const tools = {
  'gmail.get_profile': { email: 'person@example.com' },
  'gmail.search_emails': {
    emails: [
      {
        id: 'aaaaaaaaaa01',
        thread_id: 'bbbbbbbbbb01',
        email_ts: new Date(1_500_000).toISOString(),
        subject: 'Synthetic receipt',
      },
    ],
  },
}
export const answer = JSON.stringify({
  complete: true,
  events: [{ index: 0, kind: 'receipt', summary: 'Synthetic update' }],
})
