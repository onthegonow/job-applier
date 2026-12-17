import { createFileRoute } from '@tanstack/react-router'
import { Letters } from '@/pages/Letters'

export const Route = createFileRoute('/app/letters')({ component: Letters })
