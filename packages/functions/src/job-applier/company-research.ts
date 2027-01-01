import { lookup } from 'node:dns/promises'
import { request } from 'node:https'
import { load } from 'cheerio'
import ipaddr from 'ipaddr.js'
import type { z } from 'zod'
import type { CompanyFacts, CompanySources } from './company.schemas.js'

type Facts = z.infer<typeof CompanyFacts>
type Site = z.infer<typeof CompanySources>
type Page = { url: string; html: string }
const clean = (value: unknown) =>
  typeof value === 'string' ? value.replace(/\s+/gu, ' ').trim() : ''
const domain = (url: URL) => url.hostname.replace(/^www\./i, '')
export function publicPage(input: string, origin?: URL) {
  try {
    const url = new URL(input, origin)
    if (
      url.protocol !== 'https:' ||
      url.port ||
      url.username ||
      url.password ||
      !url.hostname.includes('.') ||
      ipaddr.isValid(url.hostname) ||
      url.hostname.endsWith('.local') ||
      (origin && domain(origin) !== domain(url))
    )
      return
    url.hash = ''
    url.search = ''
    return url
  } catch {
    return
  }
}

// Resolve once per hop and connect to that public address. Never forward a browser session.
export const fetchCompanyPage = async (address: string) => (await readPublicAddress(address)).page
/** The words of a page. `missing` is the status of an address that no longer has one. */
export async function readPublicPage(address: string) {
  // The request leaves the query out, and without it an address may be another page.
  if (!URL.canParse(address) || new URL(address).search) return { page: null, missing: null }
  const { page, missing = null } = await readPublicAddress(address)
  if (!page) return { page: null, missing }
  const html = load(page.html)
  html('script,style,noscript').remove()
  return { page: { url: page.url, text: html('body').text() }, missing }
}
async function readPublicAddress(address: string): Promise<{ page?: Page; missing?: number }> {
  const origin = publicPage(address)
  if (!origin) return {}
  let url: URL | undefined = origin
  for (let hop = 0; url && hop < 4; hop++) {
    const target: URL = url
    const addresses = await lookup(target.hostname, { family: 4, all: true })
    const ip = addresses.find((entry) => ipaddr.parse(entry.address).range() === 'unicast')
    if (!ip) return {}
    const response = await new Promise<{ html?: string; redirect?: string; missing?: number }>(
      (resolve, reject) => {
        const req = request(
          {
            hostname: ip.address,
            servername: target.hostname,
            path: target.pathname,
            method: 'GET',
            agent: false,
            signal: AbortSignal.timeout(12000),
            headers: {
              Host: target.hostname,
              Accept: 'text/html',
              'Accept-Encoding': 'identity',
              'User-Agent': 'JobApplier/1.0',
            },
          },
          (res) => {
            const status = res.statusCode ?? 0
            if (status >= 300 && status < 400) {
              resolve({ redirect: res.headers.location })
              res.destroy()
              return
            }
            if (status === 429 || status === 408 || status >= 500) {
              reject(new Error('Company website temporarily unavailable.'))
              res.destroy()
              return
            }
            if (status === 404 || status === 410) {
              resolve({ missing: status })
              res.destroy()
              return
            }
            if (status !== 200 || !res.headers['content-type']?.includes('text/html')) {
              resolve({})
              res.destroy()
              return
            }
            const parts: Buffer[] = []
            let size = 0
            res.on('data', (chunk: Buffer) => {
              size += chunk.length
              if (size > 4_000_000) {
                resolve({})
                res.destroy()
                return
              }
              parts.push(chunk)
            })
            res.on('error', reject)
            res.on('end', () => resolve({ html: Buffer.concat(parts).toString('utf8') }))
          },
        )
        req.on('error', reject)
        req.end()
      },
    )
    if (response.missing) return { missing: response.missing }
    if (response.html) return { page: { url: target.href, html: response.html } }
    url = response.redirect ? publicPage(response.redirect, target) : undefined
  }
  return {}
}

const financing =
  /\b(?:rais(?:ed|es|ing)|secur(?:es|ed)|clos(?:es|ed)|funding|financing|investment)\b/i
const round =
  /\b(?:series\s+[a-z]\d?|pre-seed|seed round)\b|(?:[$€£]|\b(?:USD|EUR|GBP)\s*)\s*\d[\d,.]*(?:\s*(?:million|billion|[mb]))?\b/i
const hiring =
  /\b(\d[\d,]*(?:\s*[-–]\s*\d[\d,]*)?\+?)\s+(?:full.time\s+)?(?:employees|team members|people (?:worldwide|globally|across))\b/i
const summary = (s: string) =>
  clean(s)
    .split(/(?<=[.!?])\s+(?=[A-Z])/)
    .slice(0, 2)
    .join(' ')
function orgFacts(value: unknown): Facts {
  if (!value || typeof value !== 'object') return {}
  if (Array.isArray(value)) return value.map(orgFacts).find((v) => Object.keys(v).length > 0) ?? {}
  const org = value as Record<string, unknown>
  if (org['@graph']) return orgFacts(org['@graph'])
  if (!['Organization', 'Corporation', 'LocalBusiness'].includes(clean(org['@type']))) return {}
  const count = org.numberOfEmployees
  const n = typeof count === 'object' && count !== null && 'value' in count ? count.value : count
  const employees = typeof n === 'number' || typeof n === 'string' ? String(n) : ''
  const product = summary(clean(org.description))
  const industry = clean(org.industry)
  return {
    ...(clean(org.name) && { name: clean(org.name) }),
    ...(industry && industry.length < 110 && { industry }),
    ...(product.length > 30 && product.length < 560 && { product }),
    ...(/^\d[\d,]*\+?$/.test(employees) && { employees }),
  }
}
const aboutPath = /\/(?:about|company|our-story)(?:[-/]|$)/i
/**
 * Whether the company says here what it is. Customers’ words and case studies also name it or say
 * “we”, so a sentence counts only when it defines the company by name, or is on its page about itself.
 */
function saysItself(line: string, firstWord: string, about: boolean) {
  if (/[“”„«»"]|\b(?:us|me|my)\b/i.test(line)) return false
  const own = line.toLowerCase().replace(/^the\s+/, '')
  const rest = own.startsWith(firstWord) ? own.slice(firstWord.length) : null
  if (rest === null || /^[\p{L}\p{N}]/u.test(rest)) return about && /^(?:we|our)\b/i.test(line)
  return about || /^[^,;:]{0,40}?\s(?:is|are)\s(?:an?|the|one)\s/.test(rest)
}
const letters = (name: string) =>
  clean(name)
    .toLowerCase()
    .replace(/[\s,]+(?:inc|ltd|llc|plc|gmbh|ag|se|corp)\.?$/, '')
    .replace(/[^\p{L}\p{N}]/gu, '')
/** Whether a page calls itself by this name, so that it is not another company’s website. */
export function isSiteOf({ html, url }: Page, name: string) {
  const $ = load(html)
  const title = clean($('title').first().text())
  const names = [
    domain(new URL(url)),
    clean($('meta[property="og:site_name"]').attr('content')),
    clean($('meta[name="application-name"]').attr('content')),
    title,
    ...title.split(/\s[-–—|·•]\s|[:|]\s/),
    ...$('script[type="application/ld+json"]')
      .toArray()
      .map((script) => {
        try {
          return orgFacts(JSON.parse($(script).text())).name ?? ''
        } catch {
          return ''
        }
      }),
  ]
  return names.some((each) => !!letters(each) && letters(each) === letters(name))
}
export function extractCompanyPage(page: Page, name: string) {
  const $ = load(page.html)
  const facts: Facts = {}
  for (const script of $('script[type="application/ld+json"]').toArray()) {
    try {
      Object.assign(facts, orgFacts(JSON.parse($(script).text())))
    } catch {
      continue
    }
  }
  const brand = facts.name || clean($('meta[property="og:site_name"]').attr('content'))
  if (brand && brand.length <= 200 && brand.toLowerCase() === clean(name).toLowerCase())
    facts.name = brand
  else delete facts.name
  $('script,style,noscript,nav,footer,form,svg,blockquote,q').remove()
  const description = summary(
    $('meta[name="description"],meta[property="og:description"]').first().attr('content') ?? '',
  )
  const lines = $('h1,h2,h3,p,li')
    .toArray()
    .map((e) => clean($(e).text()))
    .filter((l) => l.length && l.length <= 650)
  const sentences = lines.flatMap((line) => line.split(/(?<=[.!?])\s+(?=[A-Z])/))
  const product =
    description ||
    sentences.find((l) =>
      /\b(?:we|our platform)\s+(?:make|build|develop|help|provide|automate|enable)/i.test(l),
    )
  if (
    !facts.product &&
    product &&
    product.length > 28 &&
    product.length <= 560 &&
    !/cookie|sign in|access denied|enable javascript/i.test(product)
  )
    facts.product = product
  const industry =
    clean($('meta[name="industry"]').attr('content')) ||
    sentences.find((l) => /^Industry\s*:/i.test(l))?.replace(/^Industry\s*:\s*/i, '')
  if (industry && industry.length < 110) facts.industry = industry
  const firstWord = name.toLowerCase().split(/\s+/)[0]
  const attributed = (s: string) => s.toLowerCase().includes(firstWord) || /\b(?:we|our)\b/i.test(s)
  const about = aboutPath.test(new URL(page.url).pathname)
  const overview = sentences.filter(
    (line) =>
      line.length >= 35 &&
      line.length <= 270 &&
      saysItself(line, firstWord, about) &&
      /\b(?:is|are|was founded|founded in|mission|serves?|helps?|works? with|speciali[sz]es?|headquartered|based in|focus(?:es)? on|builds?|develops?|makes?|provides?|offers?|enables?|supports?)\b/i.test(
        line,
      ) &&
      !/(?:cookie|privacy|sign in|subscribe|hiring|careers|apply now|award|certifi|quadrant|©)/i.test(
        line,
      ) &&
      !financing.test(line) &&
      !facts.product?.includes(line),
  )
  const excerpt = [...new Set(overview)].slice(0, 2).join(' ')
  if (excerpt) facts.summary = excerpt
  const raised = sentences.find(
    (l) =>
      attributed(l) &&
      financing.test(l) &&
      round.test(l) &&
      !/(?:customers?|clients?|portfolio companies|seeking|plans to raise|looking to raise|targeting a)/i.test(
        l,
      ) &&
      l.length < 420,
  )
  if (raised) {
    facts.financing = raised
    facts.financingUrl = page.url
  }
  const employees = sentences.find(
    (l) =>
      hiring.test(l) &&
      !/(?:customers?|clients?|more than half|companies with)/i.test(l) &&
      (attributed(l) || /^\d/.test(l)),
  )
  facts.employees ??= employees?.match(hiring)?.[1]
  if (facts.employees) facts.employeesUrl = page.url
  const urls = $('a[href]')
    .toArray()
    .map((a) => publicPage($(a).attr('href') ?? '', new URL(page.url))?.href)
    .filter((link): link is string => !!link && link !== page.url)
  return {
    facts,
    about: urls.find((s) => aboutPath.test(new URL(s).pathname)),
    news:
      urls.find((s) => /rais(?:e|ing)|funding|financ|series-[a-z]/i.test(s)) ??
      urls.find((s) => /\/(?:press|news|newsroom)\/?$/i.test(s)),
  }
}
export async function researchWebsite(name: string, site: Site, read = fetchCompanyPage) {
  const home = await read(site.website)
  const found = home ? extractCompanyPage(home, name) : undefined
  const facts = found?.facts ?? {}
  const extra = [found?.about, site.financingUrl ?? found?.news]
  const seen = new Set([site.website, home?.url])
  for (const url of extra) {
    if (!url || seen.has(url) || !publicPage(url)) continue
    seen.add(url)
    const page = await read(url)
    if (!page) continue
    const more = extractCompanyPage(page, name)
    facts.industry ??= more.facts.industry
    if (url === found?.about) {
      facts.product ??= more.facts.product
      if (more.facts.summary && more.facts.summary !== facts.product)
        facts.summary = more.facts.summary
      else if (!facts.summary && more.facts.product && more.facts.product !== facts.product)
        facts.summary = more.facts.product
    }
    if (more.facts.employees) {
      facts.employees = more.facts.employees
      facts.employeesUrl = page.url
    }
    if (more.facts.financing) {
      facts.financing = more.facts.financing
      facts.financingUrl = page.url
    } else if (
      !facts.financing &&
      more.news &&
      !seen.has(more.news) &&
      /rais|funding|series-/i.test(more.news)
    ) {
      seen.add(more.news)
      const release = await read(more.news)
      if (release) {
        const result = extractCompanyPage(release, name)
        if (result.facts.financing) {
          facts.financing = result.facts.financing
          facts.financingUrl = release.url
        }
      }
    }
  }
  if (!facts.employees && site.employees && site.employeesUrl && publicPage(site.employeesUrl)) {
    facts.employees = site.employees
    facts.employeesUrl = site.employeesUrl
  }
  return { facts, available: !!home || Object.keys(facts).length > 0 }
}
