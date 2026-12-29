import { desktop } from '@/lib/desktop'

/** Settings and the notice on the pages read the same answer. */
export const browserSetupKey = ['browser-setup']
export const readBrowserSetup = () => desktop.post('/browser/setup', {})
/** The sign-in window closes by itself once the person is signed in. */
export const signingInEvery = (data?: { signingIn: boolean }) => (data?.signingIn ? 2000 : false)
