import { m } from '@/i18n/messages'
import type { Reason } from './decisions'

/** Why the person turned a suggestion down. */
export const reasons: Record<Reason, typeof m.lab__reasonWording> = {
  wording: m.lab__reasonWording,
  untrue: m.lab__reasonUntrue,
  irrelevant: m.lab__reasonIrrelevant,
  length: m.lab__reasonLength,
}
