import type { JSONValue } from '@pikku/core/utils'
import { z } from 'zod'

/** Any JSON. Pikku wants data nobody can describe declared as this, not as `unknown` (PKU466). */
export const Json = z.json() as z.ZodType<JSONValue>
