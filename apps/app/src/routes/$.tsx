import { createFileRoute } from '@tanstack/react-router'
import { DefaultNotFoundPage } from '@/components/DefaultNotFoundPage'

// Every address that no other route takes. As a route of its own it hydrates the one prerendered
// page as the others do. The root's notFoundComponent does not: it leaves out a boundary that
// the page has, and React reports a mismatch.
export const Route = createFileRoute('/$')({ ssr: false, component: DefaultNotFoundPage })
