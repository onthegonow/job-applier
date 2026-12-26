import { createFileRoute } from '@tanstack/react-router'
import { Preferences } from '@/pages/Preferences'

export const Route = createFileRoute('/app/rules')({ component: Preferences })
