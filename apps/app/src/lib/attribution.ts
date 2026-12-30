import { createContext } from 'react'
import type { Controller } from '@/components/editor/Attribution'

/** In a file without components, so a hot update of one does not cut the open page off from it. */
export const AttributionContext = createContext<Controller | null>(null)
