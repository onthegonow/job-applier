import type { z } from 'zod'
// The words Settings shows. Read here too, so the main thread is told the same.
import words from '../../../../apps/app/messages/en.json' with { type: 'json' }
import type { AssistantFix, AssistantProblem } from '../functions/providers/provider.schemas.js'

const fixes: Partial<Record<z.infer<typeof AssistantProblem>, z.infer<typeof AssistantFix>>> = {
  not_installed: 'provider__fixInstall',
  cannot_open: 'provider__fixOpen',
  signed_out: 'provider__fixSignIn',
  preview: 'provider__fixPreview',
  no_plugin: 'provider__fixPlugin',
  no_thread: 'provider__fixThread',
  old_plugin: 'provider__fixOldPlugin',
  not_listening: 'provider__fixListening',
  quota: 'provider__fixQuota',
  timeout: 'provider__fixTimeout',
}

type Trouble = { problem: z.infer<typeof AssistantProblem> | null; resumeAt: number | null }

/** The message that says what stands in the way of an assistant, and what to do about it. */
export function fixOf({ problem, resumeAt }: Trouble): z.infer<typeof AssistantFix> | null {
  if (!problem) return null
  if (problem === 'quota' && resumeAt) return 'provider__fixQuotaUntil'
  return fixes[problem] ?? 'provider__fixAnswer'
}

/** That message in full, for the main thread of either assistant. */
export function fixWords(assistant: Trouble & { name: string }): string | null {
  const fix = fixOf(assistant)
  return (
    fix &&
    words[fix]
      .replaceAll('{name}', assistant.name)
      .replaceAll('{when}', new Date(assistant.resumeAt ?? 0).toLocaleString())
  )
}
