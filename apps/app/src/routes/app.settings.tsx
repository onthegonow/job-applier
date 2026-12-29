import { createFileRoute } from '@tanstack/react-router'
import { Settings } from '@/pages/Settings'

// `focus` names a section, as in `focus=email`. The parent route checks it.
export const Route = createFileRoute('/app/settings')({ component: Settings })
