import { createFileRoute } from '@tanstack/react-router'
import { Workflows } from '@/pages/Workflows'

export const Route = createFileRoute('/app/workflows')({ component: Workflows })
