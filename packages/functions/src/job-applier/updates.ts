import type { SingletonServices } from '#pikku/function'
import app from '../../../../package.json' with { type: 'json' }
import { newerVersion } from '../../../../release/version.ts'

export const installedVersion = app.version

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
