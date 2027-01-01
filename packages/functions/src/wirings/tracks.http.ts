import { wireHTTP } from '#pikku/http'
import { readTracks, removeTrack, saveTrack } from '../functions/scoring/tracks.function.js'
import { localOperator } from '../middleware/local-operator.middleware.js'

wireHTTP({
  method: 'post',
  route: '/search/tracks/read',
  auth: false,
  func: readTracks,
  middleware: [localOperator],
})
wireHTTP({
  method: 'post',
  route: '/search/tracks/save',
  auth: false,
  func: saveTrack,
  middleware: [localOperator],
})
wireHTTP({
  method: 'post',
  route: '/search/tracks/remove',
  auth: false,
  func: removeTrack,
  middleware: [localOperator],
})
