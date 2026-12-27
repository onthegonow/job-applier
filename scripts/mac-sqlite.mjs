// Builds the SQLite library the packaged Mac server carries. Bun needs one that can
// load extensions, and Pikku otherwise copies the build Mac's Homebrew library, which
// only supports the macOS version that Mac runs. The source comes from a locked
// development dependency; none of that package's own code is run or shipped.
import { $ } from 'bun'
import { statSync } from 'node:fs'
import { resolve } from 'node:path'
import conf from '../apps/app/src-tauri/tauri.macos.conf.json' with { type: 'json' }

const source = resolve('node_modules/better-sqlite3/deps/sqlite3')
const folder = resolve('.deploy/mac')
export const library = `${folder}/libsqlite3.dylib`

const options = [
  'ENABLE_API_ARMOR',
  'ENABLE_COLUMN_METADATA',
  'ENABLE_DBSTAT_VTAB',
  'ENABLE_FTS3',
  'ENABLE_FTS3_PARENTHESIS',
  'ENABLE_FTS5',
  'ENABLE_MATH_FUNCTIONS',
  'ENABLE_PREUPDATE_HOOK',
  'ENABLE_RTREE',
  'ENABLE_SESSION',
  'ENABLE_STAT4',
  'USE_URI=1',
  'THREADSAFE=1',
].map((option) => `-DSQLITE_${option}`)

/** With `reuse`, one made earlier is kept until its source or this file changes. */
export async function buildSqlite({ reuse = false } = {}) {
  const made = statSync(library, { throwIfNoEntry: false })?.mtimeMs ?? 0
  const inputs = ['bun.lock', 'scripts/mac-sqlite.mjs', 'apps/app/src-tauri/tauri.macos.conf.json']
  if (reuse && inputs.every((file) => statSync(file).mtimeMs < made)) return library
  await $`mkdir -p ${folder}`
  await $`xcrun clang -dynamiclib -O2 -arch arm64 -mmacosx-version-min=${conf.bundle.macOS.minimumSystemVersion} ${options} -install_name @rpath/libsqlite3.dylib -o ${library} ${source}/sqlite3.c`
  return library
}
