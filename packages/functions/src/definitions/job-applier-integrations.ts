import { defineSecret } from '#pikku/secrets'
import { z } from 'zod'

export const JobApplierIntegrationString = z.string().min(1)

defineSecret({
  name: 'jobApplierGoogleAccessToken',
  displayName: 'Job Applier Google Sheets Access Token',
  secretId: 'JOB_APPLIER_GOOGLE_ACCESS_TOKEN',
  description: 'Optional OAuth access token for the selected Google Sheets tracker.',
  schema: JobApplierIntegrationString,
  optional: true,
})
