import { createContext } from 'react'
export type ReviewState = { kind: string; ids: string[] }
export const ReviewLinks = createContext<ReviewState | undefined>(undefined)
