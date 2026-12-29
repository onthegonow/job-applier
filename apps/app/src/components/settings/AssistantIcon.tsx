import { Asterisk, Bot, MessageCircle } from 'lucide-react'

// Neutral marks. OpenAI and Anthropic both ask for permission before an app shows their logos.
const icons: Record<string, typeof Bot> = { codex: MessageCircle, claude: Asterisk }

export function AssistantIcon({ id }: { id: string }) {
  const Icon = icons[id] ?? Bot
  return <Icon aria-hidden className="size-5" />
}
