import { join } from 'node:path'
import { hasEditor } from '../job-applier/drafts.js'
import { jobApplierPaths, pathExists } from '../job-applier/storage.js'
import { installedAssistants } from '../providers/detect.js'

/**
 * What this Mac already has. A new install has none of it: the tracker opens
 * anyway, and each screen that needs something says what to add and where.
 */
export function setupState(paths = jobApplierPaths()) {
  return {
    folder: paths.local,
    // One region is enough to open the editor.
    resume: hasEditor('us', paths.root) || hasEditor('eu', paths.root),
    letterProfile: pathExists(join(paths.local, 'letter-profile.json')),
    scoringProfile: pathExists(join(paths.local, 'profile.json')),
    assistant: installedAssistants().length > 0,
  }
}
