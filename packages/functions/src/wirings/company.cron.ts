import { wireScheduler } from '#pikku/scheduler'
import { recoverCompanyResearch } from '../functions/companies/company.function.js'
wireScheduler({
  name: 'recoverCompanyResearch',
  schedule: '0 * * * *',
  func: recoverCompanyResearch,
})
