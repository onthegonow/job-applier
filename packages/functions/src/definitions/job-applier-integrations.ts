import { defineVariable } from '#pikku/variables'
import { defineSecret } from '#pikku/secrets'
import { z } from 'zod'

export const JobApplierIntegrationString = z.string().min(1)

defineVariable({
  name: 'jobApplierLlmUrl',
  displayName: 'Job Applier LLM Endpoint',
  variableId: 'JOB_APPLIER_LLM_URL',
  description: 'OpenAI-compatible endpoint for extracting requirements from a selected posting.',
  schema: JobApplierIntegrationString,
  optional: true,
})

defineVariable({
  name: 'jobApplierLlmModel',
  displayName: 'Job Applier LLM Model',
  variableId: 'JOB_APPLIER_LLM_MODEL',
  description: 'Model identifier used by the configured requirements endpoint.',
  schema: JobApplierIntegrationString,
  optional: true,
})

defineSecret({
  name: 'jobApplierLlmApiKey',
  displayName: 'Job Applier LLM API Key',
  secretId: 'JOB_APPLIER_LLM_API_KEY',
  description: 'Optional bearer credential for the explicitly configured model endpoint.',
  schema: JobApplierIntegrationString,
  optional: true,
})

defineSecret({
  name: 'jobApplierGoogleAccessToken',
  displayName: 'Job Applier Google Sheets Access Token',
  secretId: 'JOB_APPLIER_GOOGLE_ACCESS_TOKEN',
  description: 'Optional OAuth access token for the selected Google Sheets tracker.',
  schema: JobApplierIntegrationString,
  optional: true,
})
