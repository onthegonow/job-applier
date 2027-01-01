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

type Request = {
  header: (name: string) => string | null | undefined
  method: () => string
}
function refuseElsewhere(req: Request | undefined) {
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
}

export const localOperator = pikkuMiddleware({
  name: 'localOperator',
  description: 'Restricts desktop operations to the same loopback origin.',
  func: async (_services, { http }, next) => {
    refuseElsewhere(http?.request)
    await next()
  },
})

export const localStream = pikkuMiddleware({
  name: 'localStream',
  description:
    'Restricts a live stream to the same loopback origin when it opens. Pikku asks again every minute whether an open stream may go on, and then there is no request to look at.',
  func: async (_services, { http, channel }, next) => {
    if (http || !channel) refuseElsewhere(http?.request)
    await next()
  },
})
