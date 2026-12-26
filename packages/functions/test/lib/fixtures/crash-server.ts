// The same server, except that it dies the moment it would start the named workflow, which is
// after the save that asked for it, or the moment it looks up any website ("website").
import './record-outbound.js'
import dns from 'node:dns'
import { syncBuiltinESMExports } from 'node:module'
import { KyselyWorkflowService } from '@pikku/kysely'

const crashBefore = process.env.TEST_CRASH_BEFORE
const { startWorkflow } = KyselyWorkflowService.prototype
KyselyWorkflowService.prototype.startWorkflow = function (this: KyselyWorkflowService, ...args) {
  if (args[0] === crashBefore) process.kill(process.pid, 'SIGKILL')
  return startWorkflow.apply(this, args)
}
if (crashBefore === 'website') {
  const die = () => process.kill(process.pid, 'SIGKILL')
  Object.assign(dns, { lookup: die })
  Object.assign(dns.promises, { lookup: die })
  syncBuiltinESMExports()
}
await import('./preview-server.js')
