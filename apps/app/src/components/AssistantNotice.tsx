import { m } from '@/i18n/messages'
import { useAutomationRefusal } from '@/lib/provider'

const texts = {
  forms: m.provider__noForms,
  outreach: m.provider__noOutreach,
  listings: m.provider__noListings,
  mail: m.provider__noMail,
}

/** Says plainly that a feature does not run on the chosen assistant yet. */
export function AssistantNotice({ feature }: { feature: keyof typeof texts }) {
  const refusal = useAutomationRefusal()
  if (!refusal) return null
  return (
    <p role="note" className="rounded-lg border bg-muted p-3 text-sm">
      {refusal.name ? texts[feature]({ name: refusal.name }) : m.provider__chooseFirst()}
    </p>
  )
}
