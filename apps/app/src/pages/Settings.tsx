import { useQuery } from '@tanstack/react-query'
import { useSearch } from '@tanstack/react-router'
import { Download, Mail, ShieldCheck, Timer } from 'lucide-react'
import { useState } from 'react'
import { MailSetting, useMailSettings } from '@/components/MailSetting'
import { AppUpdates } from '@/components/AppUpdates'
import { PrivacySetting, useFormPreferences } from '@/components/PrivacySetting'
import { CheckIntervals, everyText, useIntervals } from '@/components/settings/CheckIntervals'
import { Section } from '@/components/settings/Section'
import { SetupFlow } from '@/components/settings/SetupFlow'
import { asI18n, m } from '@/i18n/messages'
import { desktop } from '@/lib/desktop'
import { useLanding } from '@/lib/landing'
import { useFinish } from '@/lib/onboarding'
import { useAssistants } from '@/lib/provider'
import { useUpdates } from '@/lib/updates'

export function Settings() {
  const { focus } = useSearch({ from: '/app/settings' })
  const finish = useFinish()
  const setup = useAssistants().data
  const mail = useMailSettings().data
  const intervals = useIntervals().data
  const forms = useFormPreferences().data
  const { installed, latest, available } = useUpdates()
  const preview = useQuery({
    queryKey: ['preview'],
    queryFn: () => desktop.post('/editor/preview', {}),
    staleTime: Infinity,
  })
  const [open, setOpen] = useState<Partial<Record<string, boolean>>>({})
  const target =
    focus === 'email' || focus === 'privacy' || focus === 'updates' || focus === 'checks'
      ? focus
      : undefined
  const { ref } = useLanding(target, target === 'email' ? !!setup || undefined : true, () => {
    if (target) setOpen((all) => ({ ...all, [target]: true }))
  })
  const place = (id: 'email' | 'privacy' | 'updates' | 'checks') => ({
    open: !!open[id],
    onOpenChange: (to: boolean) => setOpen((all) => ({ ...all, [id]: to })),
    ref: target === id ? ref : undefined,
  })
  return (
    <div className="mx-auto max-w-4xl space-y-5 py-6">
      <h1 className="text-2xl font-semibold tracking-tight">{m.provider__settings()}</h1>
      {finish.isSuccess && <p role="status">{m.settings__finished()}</p>}
      <SetupFlow focus={focus} finish={finish} />
      <div className="divide-y rounded-xl border bg-background shadow-sm">
        {preview.data?.preview === false && setup && (
          <Section
            title={m.settings__email()}
            icon={Mail}
            result={
              mail &&
              (mail.mailbox
                ? mail.enabled
                  ? asI18n(mail.mailbox)
                  : m.settings__emailByHand({ address: mail.mailbox })
                : m.settings__emailOff())
            }
            {...place('email')}
          >
            <MailSetting setup={setup} />
          </Section>
        )}
        <Section
          title={m.settings__privacy()}
          icon={ShieldCheck}
          result={
            forms &&
            (forms.agreeToPrivacyTerms ? m.settings__privacyOn() : m.settings__privacyOff())
          }
          {...place('privacy')}
        >
          <PrivacySetting />
        </Section>
        <Section
          title={m.settings__updates()}
          icon={Download}
          result={
            available && latest
              ? m.settings__updateReady({ version: latest })
              : installed
                ? m.update__installed({ version: installed })
                : null
          }
          {...place('updates')}
        >
          <AppUpdates />
        </Section>
        <Section
          title={m.refresh__title()}
          icon={Timer}
          result={
            intervals &&
            m.refresh__result({
              email: everyText(intervals.email),
              linkedin: everyText(intervals.linkedin),
            })
          }
          {...place('checks')}
        >
          <CheckIntervals mailbox={!!mail?.mailbox} />
        </Section>
      </div>
    </div>
  )
}
