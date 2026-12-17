import { wireHTTP } from '#pikku/http'
import {
  confirmConnectorCatalogSync,
  getCatalogSyncStatus,
  planConnectorCatalogSync,
  startManualCatalogSync,
} from '../functions/workflow/sheet-sync.function.js'
import { localOperator } from '../middleware/local-operator.middleware.js'

wireHTTP({
  method: 'get',
  route: '/job-applier/sheet-sync',
  func: getCatalogSyncStatus,
  auth: false,
  middleware: [localOperator],
})
wireHTTP({
  method: 'post',
  route: '/job-applier/sheet-sync',
  func: startManualCatalogSync,
  auth: false,
  middleware: [localOperator],
})
wireHTTP({
  method: 'post',
  route: '/job-applier/sheet-sync/plan',
  func: planConnectorCatalogSync,
  auth: false,
  middleware: [localOperator],
})
wireHTTP({
  method: 'post',
  route: '/job-applier/sheet-sync/confirm',
  func: confirmConnectorCatalogSync,
  auth: false,
  middleware: [localOperator],
})
