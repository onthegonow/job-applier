import { InvalidOriginError } from '#pikku/error'
import { pikkuMiddleware } from '#pikku/middleware'

const loopbackHost = /^(127\.0\.0\.1|localhost)(:\d{1,5})?$/

export function allowsLocalRequest(
  host: string | null | undefined,
  origin: string | null | undefined,
  method: string,
  fetchSite?: string | null,
) {
  if (!host || !loopbackHost.test(host) || fetchSite === 'cross-site') return false
  if (origin && origin !== `http://${host}`) return false
  return Boolean(origin) || /^(GET|HEAD)$/i.test(method)
}

export const localOperator = pikkuMiddleware({
  name: 'localOperator',
  description: 'Restricts desktop operations to the same loopback origin.',
  func: async (_services, { http }, next) => {
    const req = http?.request
    if (
      !req ||
      !allowsLocalRequest(
        req.header('host'),
        req.header('origin'),
        req.method(),
        req.header('sec-fetch-site'),
      )
    ) {
      throw new InvalidOriginError('Use the local Job Applier editor.')
    }
    await next()
  },
})
