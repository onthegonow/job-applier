import { TypedSecretService } from '#pikku/secrets/pikku-secrets.gen.js'
import { TypedVariablesService } from '#pikku/variables/pikku-variables.gen.js'
import { pikkuServices, pikkuWireServices } from '#pikku/setup'

export const createSingletonServices = pikkuServices(async (config, existingServices) => {
  if (!existingServices.kysely) throw new Error('The Pikku host must provide Kysely')
  return {
    config,
    secrets: new TypedSecretService(existingServices.secrets),
    variables: new TypedVariablesService(existingServices.variables),
  }
})

export const createWireServices = pikkuWireServices(async () => ({}))
