import { mkdirSync, utimesSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { Persona } from './personas.js'

/** Puts the résumés of an invented person in this home folder, each as old as it should be. */
export function makeHome(home: string, { files }: Persona) {
  for (const { path, text, daysOld } of files) {
    const file = join(home, path)
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, text)
    const at = Date.now() / 1000 - daysOld * 86_400
    utimesSync(file, at, at)
  }
}
