import { TypedSecretService } from '#pikku/secrets/pikku-secrets.gen.js'
import { TypedVariablesService } from '#pikku/variables/pikku-variables.gen.js'
import { z } from 'zod'
import { pikkuServices, pikkuWireServices } from '#pikku/setup'

const MailAccount = z.object({ host: z.string().min(1), port: z.number().int() })

export const createSingletonServices = pikkuServices(async (config, existingServices) => {
  if (!existingServices.kysely) throw new Error('The Pikku host must provide Kysely')
  const secrets = new TypedSecretService(existingServices.secrets)
  const secret = 'EMAIL_SEND_CREDENTIALS'
  const account = (await secrets.hasSecret(secret))
    ? (await secrets.getSecret(secret)).reveal()
    : undefined
  // Without a mail account that can be read, bug reports are only kept. Updates never wait for it.
  const ready = MailAccount.safeParse(account).success
  if (account !== undefined && !ready)
    existingServices.logger?.error(`${secret} has no mail host and port, so no mail is sent.`)
  return {
    config,
    secrets,
    ownerMail: { ready },
    variables: new TypedVariablesService(existingServices.variables),
  }
})

export const createWireServices = pikkuWireServices(async () => ({}))
