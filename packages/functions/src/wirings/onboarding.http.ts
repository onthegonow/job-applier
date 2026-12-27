import { wireHTTP } from '#pikku/http'
import {
  finishOnboarding,
  readMainResume,
  readOnboarding,
  requestResumeUpload,
  saveJobSearch,
  saveMainResume,
  saveResumePreferences,
  suggestJobSearch,
} from '../functions/app/onboarding.function.js'
import {
  approveMainResume,
  getResumeReading,
  readResumeAgain,
} from '../functions/app/resume-reading.function.js'
import { localOperator } from '../middleware/local-operator.middleware.js'

wireHTTP({
  method: 'post',
  route: '/onboarding/read',
  auth: false,
  func: readOnboarding,
  middleware: [localOperator],
})
wireHTTP({
  method: 'post',
  route: '/onboarding/resume/upload',
  auth: false,
  func: requestResumeUpload,
  middleware: [localOperator],
})
wireHTTP({
  method: 'post',
  route: '/onboarding/resume/save',
  auth: false,
  func: saveMainResume,
  middleware: [localOperator],
})
wireHTTP({
  method: 'post',
  route: '/onboarding/resume/open',
  auth: false,
  func: readMainResume,
  middleware: [localOperator],
})
wireHTTP({
  method: 'post',
  route: '/onboarding/resume/preferences',
  auth: false,
  func: saveResumePreferences,
  middleware: [localOperator],
})
wireHTTP({
  method: 'post',
  route: '/onboarding/search/suggest',
  auth: false,
  func: suggestJobSearch,
  middleware: [localOperator],
})
wireHTTP({
  method: 'post',
  route: '/onboarding/search/save',
  auth: false,
  func: saveJobSearch,
  middleware: [localOperator],
})
wireHTTP({
  method: 'post',
  route: '/onboarding/finish',
  auth: false,
  func: finishOnboarding,
  middleware: [localOperator],
})
wireHTTP({
  method: 'post',
  route: '/onboarding/resume/reading',
  auth: false,
  func: getResumeReading,
  middleware: [localOperator],
})
wireHTTP({
  method: 'post',
  route: '/onboarding/resume/approve',
  auth: false,
  func: approveMainResume,
  middleware: [localOperator],
})
wireHTTP({
  method: 'post',
  route: '/onboarding/resume/again',
  auth: false,
  func: readResumeAgain,
  middleware: [localOperator],
})
