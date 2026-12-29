import { load } from 'cheerio'
import { clear, countryOf, type Contact } from './answer-match.js'

/** Who the person is, as the top of a printed résumé says it. What is not there is left out. */
export function resumeContact(html: string): Contact {
  const $ = load(html)
  $('style,script').remove()
  const known = (text: string | undefined) => {
    const value = clear(text ?? '')
    return value && !/\[\[|\]\]/.test(value) ? value : undefined
  }
  const header = $('header').first()
  const mail = $('a[href^="mailto:"]').first()
  const tel = $('a[href^="tel:"]').first()
  const nameLike = (text: string) => text.length < 60 && !/[\d@/]/.test(text)
  // Text runs together without the breaks that the layout shows.
  const words = $('body *')
    .contents()
    .filter((_, node) => node.type === 'text')
    .map((_, node) => $(node).text())
    .get()
    .join(' ')
  const links = $('a[href*="linkedin.com/in/"]').first().attr('href')
  // Only what stands beside the email address or number is a contact, never a headline.
  const beside = (mail.length ? mail : tel).parent()
  const place = beside
    .contents()
    .map((_, node) => $(node).text())
    .get()
    .flatMap((text) => text.split(/[|·•\n]/))
    .map(clear)
    .find(
      (text) => text.includes(',') && text.length < 60 && !/[\d@]/.test(text) && countryOf(text),
    )
  return {
    'full name': [$('h1').first(), header.find('[data-field]').first()]
      .map((each) => known(each.text()))
      .find((text) => text && nameLike(text)),
    email:
      known(mail.text().includes('@') ? mail.text() : mail.attr('href')?.slice(7)) ??
      known(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/.exec(words)?.[0]),
    phone: known(tel.text()),
    linkedin: known(
      (
        links ?? /(?:https?:\/\/)?(?:[a-z]+\.)?linkedin\.com\/in\/[^\s<>"|,]+/i.exec(words)?.[0]
      )?.replace(/^(?!https?:)/, 'https://'),
    ),
    location: known(place),
  }
}
