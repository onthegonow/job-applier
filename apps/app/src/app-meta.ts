import { m } from '@/i18n/messages'

export const appSlug = 'app'

export const appMeta = [
  { charSet: 'utf-8' },
  { name: 'viewport', content: 'width=device-width, initial-scale=1' },
  { title: m.app__name() },
  { name: 'description', content: 'Local job search and application workspace.' },
  { property: 'og:title', content: m.app__name() },
  { property: 'og:description', content: 'Local job search and application workspace.' },
  { property: 'og:site_name', content: m.app__name() },
]
