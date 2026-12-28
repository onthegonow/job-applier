import { m } from '@/i18n/messages'

export function RoleExamples() {
  return (
    <div className="mx-auto max-w-6xl space-y-6 py-5">
      <div className="space-y-2">
        <h1 className="text-2xl font-semibold tracking-tight">{m.peers__title()}</h1>
        <p className="max-w-3xl text-sm text-muted-foreground">{m.peers__intro()}</p>
      </div>
    </div>
  )
}
