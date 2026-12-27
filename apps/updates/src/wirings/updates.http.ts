import { wireHTTP } from '#pikku/http'
import {
  getChannel,
  getRelease,
  moveChannel,
  requestReleaseUpload,
  saveInvite,
  saveRelease,
} from '../functions/owner.function.js'
import { checkInvite, checkUpdate, health, installLink } from '../functions/public.function.js'
import { inviteCode, ownerToken } from '../updates.security.js'

wireHTTP({ method: 'get', route: '/health', func: health, auth: false })

// What an installed copy asks, with its invite code as the bearer token.
wireHTTP({ method: 'get', route: '/v1/invite', func: checkInvite, middleware: [inviteCode] })
wireHTTP({
  method: 'get',
  route: '/v1/updates/:target/:arch/:current',
  func: checkUpdate,
  middleware: [inviteCode],
})
// A browser cannot send a header, so this link holds the code.
wireHTTP({ method: 'get', route: '/install/:code', func: installLink, auth: false })

// What the release scripts on the owner's Mac ask, with the owner token.
const owner = [ownerToken]
wireHTTP({
  method: 'get',
  route: '/v1/owner/channels/:channel',
  func: getChannel,
  middleware: owner,
})
wireHTTP({
  method: 'post',
  route: '/v1/owner/channels/:channel',
  func: moveChannel,
  middleware: owner,
})
wireHTTP({
  method: 'get',
  route: '/v1/owner/releases/:version',
  func: getRelease,
  middleware: owner,
})
wireHTTP({
  method: 'post',
  route: '/v1/owner/releases/:version',
  func: saveRelease,
  middleware: owner,
})
wireHTTP({
  method: 'post',
  route: '/v1/owner/releases/:version/upload',
  func: requestReleaseUpload,
  middleware: owner,
})
wireHTTP({ method: 'post', route: '/v1/owner/invites/:hash', func: saveInvite, middleware: owner })
