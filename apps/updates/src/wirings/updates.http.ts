import { wireHTTP } from '#pikku/http'
import {
  getChannel,
  getRelease,
  moveChannel,
  requestReleaseUpload,
  saveRelease,
} from '../functions/owner.function.js'
import { checkUpdate, download, health } from '../functions/public.function.js'
import { ownerToken } from '../updates.security.js'

wireHTTP({ method: 'get', route: '/health', func: health, auth: false })

// What an installed copy asks. Nothing here is private: the app checks each update's signature.
wireHTTP({
  method: 'get',
  route: '/v1/updates/:target/:arch/:current',
  func: checkUpdate,
  auth: false,
})
// The page a person downloads the app from.
wireHTTP({ method: 'get', route: '/download', func: download, auth: false })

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
