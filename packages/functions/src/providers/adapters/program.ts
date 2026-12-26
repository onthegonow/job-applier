import { delimiter, dirname, join } from 'node:path'

type Env = Record<string, string | undefined>
const inApp = 'ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex'

/**
 * The assistant program and the PATH to run it with. An app opened from Finder
 * has almost no PATH, so the usual install places are tried by name. The desktop
 * app comes first, because a shell's npm shim may be stale. `found` is false
 * when it is nowhere, and starting `binary` then fails with ENOENT.
 */
export function assistantProgram(env: Env, exists: (path: string) => boolean) {
  const { HOME: home, PATH: path = '' } = env
  const chosen = env.JOB_APPLIER_CODEX_BIN
  const folders = path.split(delimiter).filter(Boolean)
  const bins = [
    ...folders,
    ...(home ? [join(home, '.local/bin'), join(home, '.bun/bin')] : []),
    '/opt/homebrew/bin',
    '/usr/local/bin',
  ]
  const places = chosen
    ? [chosen]
    : [
        join('/Applications', inApp),
        ...(home ? [join(home, 'Applications', inApp)] : []),
        ...bins.map((folder) => join(folder, 'codex')),
      ]
  const binary = places.find((place) => exists(place))
  // A script finds its own interpreter, such as node, beside it.
  const extra = binary && !binary.includes('.app/') ? [dirname(binary)] : []
  return {
    binary: binary ?? chosen ?? 'codex',
    found: !!binary,
    path: [...new Set([...folders, ...extra])].join(delimiter),
  }
}
