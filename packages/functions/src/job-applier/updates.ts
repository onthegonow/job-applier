import type { SingletonServices } from '#pikku/function'
import app from '../../../../package.json' with { type: 'json' }

export const installedVersion = app.version

export function newerVersion(candidate: string, installed: string) {
  const current = installed.split('.').map(Number)
  const next = candidate.split('.').map(Number)
  const difference = next.findIndex((part, index) => part !== current[index])
  return difference !== -1 && next[difference] > current[difference]
}

/** What the Mac app last found. The server itself never asks the update server. */
export async function updateStatus({ kysely }: Pick<SingletonServices, 'kysely'>) {
  const found = await kysely.selectFrom('jobApplierUpdate').selectAll().executeTakeFirst()
  const latest = found?.latest ?? null
  return {
    installed: installedVersion,
    latest,
    notes: found?.notes ?? null,
    available: latest !== null && newerVersion(latest, installedVersion),
    checkedMs: found?.checkedMs ?? null,
  }
}

export async function saveFoundUpdate(
  { kysely }: Pick<SingletonServices, 'kysely'>,
  found: { latest: string | null; notes: string | null },
) {
  const values = { ...found, checkedMs: Date.now() }
  await kysely
    .insertInto('jobApplierUpdate')
    .values({ id: 1, ...values })
    .onConflict((conflict) => conflict.column('id').doUpdateSet(values))
    .execute()
}
