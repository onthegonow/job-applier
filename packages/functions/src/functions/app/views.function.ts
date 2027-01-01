import { pikkuSessionlessFunc } from '#pikku/function'
import { NoInput } from '../../schemas/app/app.schemas.js'
import { SavedViews, SaveViewInput, ViewSaved } from '../../schemas/app/views.schemas.js'

export const readViews = pikkuSessionlessFunc({
  description: 'Read how the person chose to see each part of the app.',
  auth: false,
  readonly: true,
  input: NoInput,
  output: SavedViews,
  func: async ({ kysely }) => {
    const rows = await kysely.selectFrom('jobApplierViews').select(['name', 'valueJson']).execute()
    return {
      views: Object.fromEntries(rows.map(({ name, valueJson }) => [name, JSON.parse(valueJson)])),
    }
  },
})

export const saveView = pikkuSessionlessFunc({
  description: 'Remember how the person chose to see one part of the app, for every job.',
  auth: false,
  input: SaveViewInput,
  output: ViewSaved,
  func: async ({ kysely }, { name, value }) => {
    const row = { valueJson: JSON.stringify(value), updatedMs: Date.now() }
    await kysely
      .insertInto('jobApplierViews')
      .values({ name, ...row })
      .onConflict((c) => c.column('name').doUpdateSet(row))
      .execute()
    return { saved: true as const }
  },
})
