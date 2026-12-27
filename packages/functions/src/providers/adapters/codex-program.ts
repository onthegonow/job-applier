import { refuseInPreview } from '../../lib/preview.js'
import { machine, openProgram, runProgram, warn } from '../../job-applier/storage.js'
import { programOf } from '../detect.js'
import { chatGptApp } from './apps.js'

// Only the desktop app's own program. A missing one fails to start and is reported as absent.
function command(root: string, args: string[], home?: string) {
  refuseInPreview()
  const { env } = machine()
  return {
    binary: env[chatGptApp.override] || (programOf(chatGptApp) ?? chatGptApp.paths[0]),
    args,
    cwd: root,
    env: { CODEX_HOME: home ?? env.CODEX_HOME },
  }
}

export const openCodex = (root: string, home?: string) =>
  openProgram(command(root, ['app-server', '--listen', 'stdio://'], home))

// A cancelled or timed-out turn may already have killed the stdio connection.
// Cleanup must never replay a browser action or mask its original result.
export async function archiveCodexThread(root: string, threadId: string) {
  const archive = command(root, ['archive', threadId])
  for (const delay of [0, 400, 1200]) {
    // pikku-allow-timer: Wait briefly for the local thread lock before the next archive attempt.
    if (delay) await new Promise((resolve) => setTimeout(resolve, delay))
    try {
      await runProgram(archive, 5000)
      return
    } catch {
      // The app server can briefly hold the thread lock after shutting down.
    }
  }
  warn('Job Applier could not archive its background thread ' + threadId)
}
