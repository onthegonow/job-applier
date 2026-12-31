import { wireHTTP } from '#pikku/http'
import { localOperator } from '../middleware/local-operator.middleware.js'
import { lookUpCompany, readCompanyProfile } from '../functions/companies/company.function.js'
wireHTTP({
  method: 'post',
  route: '/editor/company',
  auth: false,
  func: readCompanyProfile,
  middleware: [localOperator],
})
wireHTTP({
  method: 'post',
  route: '/editor/company/look-up',
  auth: false,
  func: lookUpCompany,
  middleware: [localOperator],
})
