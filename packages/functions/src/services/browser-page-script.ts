/** Where LinkedIn keeps its pictures, and the address of a person's portrait there. */
export const pictureHost = 'media.licdn.com'
export const portraitAddress = new RegExp(
  `^https:\\/\\/${pictureHost.replaceAll('.', '\\.')}\\/dms\\/image\\/[^?]+\\/profile-(?:displayphoto|framedphoto)`,
)

/**
 * Runs in a page of the background browser, in a world of its own that the page cannot reach. It
 * reads the page as text with a number for each control, and does one thing to one control.
 *
 * Text and not a function: a build may rewrite a function so that it no longer runs alone.
 */
export const pageScript = String.raw`(() => {
if (self.jobApplier) return
const refs = new Map(), numbers = new WeakMap()
const size = 20000
const controls = 'a[href],button,input:not([type=hidden]),select,textarea,summary,[contenteditable=""],[contenteditable=true],[contenteditable=plaintext-only],[role=button],[role=link],[role=checkbox],[role=radio],[role=combobox],[role=option],[role=menuitem],[role=tab],[role=switch],[role=textbox],[tabindex="0"]'
const skipped = 'script,style,noscript,template,svg,head'
const tidy = (text) => (text ?? '').replace(/\s+/g, ' ').trim()
const refOf = (el) => {
  if (!numbers.has(el)) {
    numbers.set(el, refs.size + 1)
    refs.set(refs.size + 1, new WeakRef(el))
  }
  return numbers.get(el)
}
const find = (ref) => {
  const el = refs.get(ref)?.deref()
  return el?.isConnected ? el : null
}
const hasMenu = (el) =>
  /^(?:|true|menu|listbox)$/.test(el.getAttribute('aria-haspopup') ?? 'none') ||
  (!el.matches('a[href]') && [tidy(el.getAttribute('aria-label')), tidy(el.innerText)].some((name) => /^(?:more|mehr)(?: (?:actions?|options?|aktionen|optionen))?$/i.test(name)))
const typed = (el) => el.matches('input,select,textarea') || el.isContentEditable
const pressed = (el) => el.matches('input[type=submit],input[type=button],input[type=reset],input[type=image]')
const roleOf = (el) =>
  el.getAttribute('role') ||
  (el.isContentEditable ? 'textbox' : el.matches('a') ? 'link' : el.matches('button,summary') || pressed(el) ? 'button'
    : el.matches('input') ? el.type : el.matches('select,textarea') ? el.localName : 'item')
const nameOf = (el) => {
  const root = el.getRootNode()
  const by = (el.getAttribute('aria-labelledby') ?? '').split(/\s+/).filter(Boolean)
    .map((id) => root.getElementById?.(id)?.innerText).join(' ')
  // A label can hold its own field, whose options are no part of the name.
  const labels = [...(el.labels ?? [])].map((label) => {
    const copy = label.cloneNode(true)
    for (const inner of copy.querySelectorAll('input,select,textarea,button,script,style')) inner.remove()
    return copy.textContent
  }).join(' ')
  const own = pressed(el) ? el.value : typed(el) ? '' : el.innerText
  return tidy(tidy(el.getAttribute('aria-label')) || tidy(by) || tidy(labels) || tidy(own) || el.alt ||
    el.querySelector?.('img[alt]')?.alt || el.placeholder || el.title).slice(0, 300)
}
/** What a list with a search field shows beside that field: its choice, or its placeholder. */
const shownBy = (el) => {
  const part = (other) => other === el || other.closest('[role=listbox]') || (other.matches('button') && !tidy(other.innerText))
  let box = el
  for (let up = el.parentElement, n = 0; up && n < 8 && [...up.querySelectorAll(controls)].every(part); up = up.parentElement, n++) box = up
  const copy = box.cloneNode(true)
  for (const other of copy.querySelectorAll('label,legend,input,button,[role=listbox],[role=alert],[role=status],[aria-live],' + skipped)) other.replaceWith(' ')
  return box === el ? '' : tidy(copy.textContent).slice(0, 300)
}
const blank = (el) =>
  el.type === 'file' ? !el.files.length : el.isContentEditable ? !el.innerText.trim() : !el.value
/**
 * What a field holds, line by line. In an editable element each paragraph and each break is one
 * line, however the page draws it: innerText adds line feeds for the space between paragraphs.
 */
const written = (el) => {
  if (!el.isContentEditable) return el.value
  const lines = []
  let now = null
  const end = () => { if (now !== null) lines.push(now); now = null }
  const visit = (node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      const range = document.createRange()
      range.selectNodeContents(node)
      if (!range.getClientRects().length) return
      // Where the page folds spaces, the browser types some of them as fixed ones.
      const folds = getComputedStyle(node.parentElement).whiteSpaceCollapse === 'collapse'
      const text = node.data.replaceAll('\ufeff', '')
      ;(folds ? text.replace(/[\n\u00a0]/g, ' ') : text).split('\n').forEach((part, i) => {
        if (i) { now ??= ''; end() }
        if (part) now = (now ?? '') + part
      })
      return
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return
    if (node.matches('br')) { now ??= ''; return end() }
    const { display } = getComputedStyle(node)
    if (display === 'none') return
    if (/^(?:inline|contents)/.test(display)) return node.childNodes.forEach(visit)
    end()
    const before = lines.length
    node.childNodes.forEach(visit)
    end()
    if (lines.length === before && !node.childElementCount && node.offsetHeight) lines.push('')
  }
  el.childNodes.forEach(visit)
  end()
  return lines.join('\n')
}
const same = (el, value) => [value, value.replaceAll('\u00a0', ' ')].includes(written(el))
const line = (el) => {
  const notes = []
  if (el.matches('a[href]')) notes.push(el.href.split(/[?#]/)[0] + (el.search ? '?…' : ''))
  if (el.matches('input[type=checkbox],input[type=radio]')) notes.push(el.checked ? 'checked' : 'not checked')
  else if (typed(el) && !pressed(el)) notes.push(blank(el) ? 'blank' : 'filled')
  const checked = el.getAttribute('aria-checked')
  if (checked) notes.push(checked === 'true' ? 'checked' : 'not checked')
  if (el.required || el.getAttribute('aria-required') === 'true') notes.push('required')
  if (el.disabled || el.getAttribute('aria-disabled') === 'true') notes.push('disabled')
  if (el.getAttribute('aria-invalid') === 'true') notes.push('invalid')
  if (el.hasAttribute('aria-expanded')) notes.push(el.getAttribute('aria-expanded') === 'true' ? 'open' : 'closed')
  if (el.matches('select')) notes.push('options: ' + [...el.options].slice(0, 80).map((o) => JSON.stringify(tidy(o.label))).join(', '))
  return '[' + refOf(el) + '] ' + roleOf(el) + ' ' + JSON.stringify(nameOf(el)) + (notes.length ? ' (' + notes.join('; ') + ')' : '')
}
const everywhere = (query, root = document) => [
  ...root.querySelectorAll(query),
  ...[...root.querySelectorAll('*')].flatMap((el) => (el.shadowRoot ? everywhere(query, el.shadowRoot) : [])),
]
/**
 * What is open on top of the page: menus and lists, then dialogs. A site may draw them at the very
 * end of its document, far from the button that opened them.
 */
const layers = () => {
  const shown = (el) => el.checkVisibility({ visibilityProperty: true, opacityProperty: true }) && (tidy(el.innerText) || el.querySelector(controls))
  const items = everywhere('[role=menuitem]').filter((el) => !el.closest('[role=menu],[role=menubar]')).map((el) => {
    let box = el
    while (box.parentElement && box.parentElement !== document.body &&
      [...box.parentElement.querySelectorAll(controls)].every((other) => other.closest('[role=menuitem]') || (roleOf(other) === 'item' && !nameOf(other)))) box = box.parentElement
    return box
  })
  const menus = [...everywhere('[role=menu],[role=listbox]'), ...items]
  return [...new Set([...menus, ...everywhere('dialog[open],[role=dialog],[role=alertdialog],[aria-modal=true]')])].filter(shown)
}
/** The layers that are read first, so that the page around them leaves them out. */
let first = new Set()
function walk(node, out, start) {
  if (node !== start && first.has(node)) return
  if (node.nodeType === Node.TEXT_NODE) {
    const text = tidy(node.data)
    if (text) out.push(text, ' ')
    return
  }
  if (node.nodeType !== Node.ELEMENT_NODE || node.matches(skipped)) return
  if (!node.checkVisibility({ visibilityProperty: true }) && getComputedStyle(node).display !== 'contents') {
    // Sites hide the real file field behind a button of their own.
    const files = node.matches('input[type=file]') ? [node] : node.querySelectorAll('input[type=file]')
    for (const file of files) out.push('\n', line(file), '\n')
    return
  }
  if (node.matches('iframe')) {
    if (/^https?:/.test(node.src)) out.push('\n[frame] ' + node.src + '\n')
    return
  }
  if (node.matches(controls)) {
    // A large clickable area holds text and controls of its own. One without a name only keeps the focus.
    const area = roleOf(node) === 'item'
    if (!area || nameOf(node)) out.push('\n', line(node), '\n')
    if (!area) return
  }
  const block = !getComputedStyle(node).display.startsWith('inline')
  if (block) out.push('\n')
  if (/^H[1-6]$/.test(node.nodeName)) out.push('# ')
  const inside = node.shadowRoot ? node.shadowRoot.childNodes
    : node.matches('slot') && node.assignedNodes().length ? node.assignedNodes() : node.childNodes
  for (const child of inside) walk(child, out, start)
  if (block) out.push('\n')
}
const change = (el) => {
  el.dispatchEvent(new Event('input', { bubbles: true }))
  el.dispatchEvent(new Event('change', { bubbles: true }))
}
let barless = false
/** What was open before a button that opens a menu was pressed. */
let awaited = null
/**
 * LinkedIn draws its page before the bar with the signed-in account, so a page without the bar is
 * not ready. One that never gets it, as for a visitor, is waited for once.
 */
const ready = () => {
  if (document.readyState !== 'complete') return false
  if (barless || !/(?:^|\.)linkedin\.com$/.test(location.hostname)) return true
  if (/^\/(?:login|uas|authwall|signup|checkpoint)/.test(location.pathname)) return true
  return !!document.querySelector('a[href*="/mynetwork"],input[type=password]')
}
/** Whose profile an address leads to. */
const slug = (url) => {
  if (!URL.canParse(url, location.href)) return undefined
  const { hostname, pathname } = new URL(url, location.href)
  return /^(?:[a-z]+\.)?linkedin\.com$/.test(hostname) ? /^\/in\/([^/]+)/.exec(pathname)?.[1].toLowerCase() : undefined
}
const wide = (el) => Math.min(el.getBoundingClientRect().width, el.getBoundingClientRect().height)
const plainLabel = /^(?:profile (?:photo|picture|image)|profil(?:foto|bild)|foto (?:de|del) perfil|photo de profil|foto del profilo)$/i
/** What the page calls a picture. */
const labels = (el) => {
  const holders = [el, el.closest('figure'), el.closest('a,button')].filter(Boolean)
  return [el.getAttribute('alt'), ...holders.flatMap((one) => [one.getAttribute('aria-label'), one.title])].map(tidy).filter(Boolean)
}
/** The places that show the name of the person whose profile this is. The page's title has it. */
const ownNames = () => {
  const title = tidy(document.title.replace(/^\(\d+\+?\)\s*/, '').replace(/\s*\|\s*LinkedIn.*$/, ''))
  if (!title || title === 'LinkedIn') return []
  const isName = (text) => text === title || (text.includes(' ') && title.startsWith(text) && !/^[\p{L}\p{N}]/u.test(title.slice(text.length)))
  return everywhere('h1,h2,h3,a,button,p,span,div').filter((el) => el.textContent.length < 200 && isName(tidy(el.textContent)) && el.checkVisibility())
}
function ofProfile(el, own, names) {
  // Small pictures in a header are shared contacts.
  if (wide(el) < 96) return { why: 'small' }
  const link = el.closest('a[href]')
  const leads = link && slug(link.href)
  if (leads) return leads === own ? { who: own } : { why: 'link to another person' }
  const said = labels(el)
  if (!said.length) return { why: 'no label' }
  if (!names.length) return { why: 'no name on the page' }
  if (!said.some((text) => plainLabel.test(text) || names.some((name) => text.includes(tidy(name.textContent))))) return { why: 'another label' }
  let card = el.parentElement
  while (card && card !== document.body && !names.some((name) => card.contains(name))) card = card.parentElement
  return card && card !== document.body ? { who: own } : { why: 'name too far away' }
}
function ofList(el, main) {
  if (main && !main.contains(el)) return { why: 'outside the list' }
  const people = 'a[href*="/in/"]'
  const link = el.closest('a[href]')
  const direct = !!link && !!slug(link.href)
  let row = direct ? link : el.parentElement
  while (row && row !== main && row !== document.body && !row.matches(people) && !row.querySelector(people)) row = row.parentElement
  if (!row || row === main || row === document.body) return { why: 'no person nearby' }
  const links = row.matches(people) ? [row] : [...row.querySelectorAll(people)]
  const who = slug(links[0].href)
  if (!who || links.some((each) => slug(each.href) !== who)) return { why: 'several people nearby' }
  // A row can show the portrait of a shared contact too, so a name has to be the row's own.
  const text = links.map((each) => tidy(each.innerText)).find(Boolean) ?? ''
  const name = tidy(links.map((each) => each.innerText.trim()).find(Boolean)?.split(/\n|[•·,]/)[0])
  const said = labels(el).filter((each) => !plainLabel.test(each))
  if (said.length) return !text || said.some((each) => text.startsWith(each.split(',')[0]) || (name && each.includes(name))) ? { who } : { why: 'another label' }
  if (direct) return wide(el) >= 48 ? { who } : { why: 'small' }
  return labels(el).length ? { who } : { why: 'no label' }
}
/** How a picture is built into the page: element and attribute names, never what they hold. */
const shapeOf = ({ el, src }) => {
  const path = []
  for (let up = el; up && up !== document.body && path.length < 8; up = up.parentElement) {
    path.push(up.localName + '[' + up.getAttributeNames().filter((name) => /^(?:alt|title|href|src|srcset|loading|role|tabindex|style|aria-[a-z]+)$/.test(name)).join(' ') + ']')
    if (up.localName === 'section') break
  }
  const link = el.closest('a[href]')
  const leads = !link ? 'no link' : slug(link.href) ? 'link to a person' : 'link elsewhere'
  const { protocol, hostname, pathname } = new URL(src, location.href)
  const known = /^(?:dms|image|v\d|aero-v1|sc|h|(?:profile|company|group|article)-[a-z]+(?:-[a-z]+)?(?:_\d+)*)$/
  const place = /^https?:$/.test(protocol)
    ? (/(?:^|\.)(?:licdn|linkedin)\.com$/.test(hostname) ? hostname : 'another host') + pathname.split('/').map((part) => (!part || known.test(part) ? part : '*')).join('/')
    : protocol
  const box = el.getBoundingClientRect()
  return path.join('<') + ' ' + leads + ' ' + place + ' ' + Math.round(box.width) + 'x' + Math.round(box.height)
}
self.jobApplier = {
  find,
  /** Waits until the page has loaded and stopped changing, for eight seconds at most. */
  settle: () => new Promise((resolve) => {
    let quiet
    const done = () => { watch.disconnect(); clearTimeout(quiet); clearTimeout(end); resolve() }
    const arm = () => {
      clearTimeout(quiet)
      quiet = setTimeout(() => (ready() ? done() : arm()), 300)
    }
    const watch = new MutationObserver(arm)
    const end = setTimeout(() => { barless = !ready(); done() }, 8000)
    watch.observe(document, { subtree: true, childList: true, characterData: true })
    arm()
  }),
  /**
   * After a press: a menu can be drawn a moment after the page was still, so the button of one is
   * given three seconds to show it.
   */
  opened: async () => {
    await self.jobApplier.settle()
    const before = awaited
    awaited = null
    const there = () => layers().some((el) => !before.has(el))
    if (!before || there()) return
    await new Promise((resolve) => {
      const done = () => { watch.disconnect(); clearTimeout(end); resolve() }
      const watch = new MutationObserver(() => there() && done())
      const end = setTimeout(done, 3000)
      watch.observe(document, { subtree: true, childList: true, attributes: true })
    })
    await self.jobApplier.settle()
  },
  /** A page that fills in later is still for a moment first. */
  wait: (seconds = 1) => new Promise((resolve) => setTimeout(resolve, seconds * 1000)).then(() => self.jobApplier.settle()),
  /**
   * The text under a heading, up to the next heading of its rank, without the page's own buttons.
   * Its more is the button that shows the rest.
   */
  section(heading) {
    const all = [...document.querySelectorAll('h1,h2,h3,h4,h5,h6')].filter((el) => el.checkVisibility())
    const start = all.find((el) => tidy(el.innerText) === heading)
    if (!start) return null
    const end = all.slice(all.indexOf(start) + 1).find((el) => el.nodeName <= start.nodeName && !start.contains(el))
    const range = document.createRange()
    range.setStartAfter(start)
    if (end) range.setEndBefore(end)
    else range.setEndAfter(document.body.lastChild)
    const more = [...document.querySelectorAll('button,[role=button]')].find((el) =>
      range.intersectsNode(el) && el.checkVisibility() && /^(?:…|\.\.\.)?\s*(?:see |show )?more$/i.test(tidy(el.innerText)))
    const holder = document.createElement('div')
    holder.append(range.cloneContents())
    for (const el of holder.querySelectorAll(skipped + ',button,[role=button],[hidden]')) el.remove()
    const text = (node) => node.nodeType === Node.TEXT_NODE ? node.data
      : node.nodeName === 'BR' ? '\n'
      : [...node.childNodes].map(text).join('') + (/^(?:P|DIV|LI|UL|OL|SECTION|H[1-6])$/.test(node.nodeName) ? '\n' : '')
    return { html: holder.innerHTML, body: text(holder).replace(/\n{3,}/g, '\n\n').trim(), more: more ? refOf(more) : null }
  },
  /**
   * The LinkedIn portraits on the page, each with the address of the person it belongs to: the one
   * in a profile's own header, or those in a list of people. In doubt a portrait is left out.
   * Beside them it says how each picture was judged, without a name, a text or a full address.
   */
  async portraits() {
    const main = document.querySelector('main,[role=main]')
    const own = /^\/in\/[^/]+\/?$/.test(location.pathname) ? slug(location.href) : undefined
    const list = /^\/search\/results\/people\/?$/.test(location.pathname)
    const page = own ? 'profile' : list ? 'list' : 'other'
    if (page === 'other') return { page, found: [], judged: [] }
    const bar = document.querySelector('a[href*="/mynetwork"]')?.closest('header,nav')
    const isPortrait = ({ src }) => /${portraitAddress.source}/.test(src)
    const seen = (el) => el.checkVisibility() && wide(el) >= 40
    const pictures = [
      ...everywhere('img').map((el) => ({ el, src: el.currentSrc || el.src })),
      ...everywhere('[style*="background"],a,button,figure').map((el) => ({ el, src: /url\("([^"]+)"\)/.exec(getComputedStyle(el).backgroundImage)?.[1] ?? '' })).filter(({ src }) => src),
    ].filter(({ el, src }) => src && !bar?.contains(el) && (seen(el) || isPortrait({ src })))
    // Only what the page loads by itself, and only for a moment.
    const late = pictures.filter((one) => isPortrait(one) && one.el.matches('img') && !one.el.complete).map(({ el }) => el)
    const ends = late.map((img) => new Promise((done) => ['load', 'error'].forEach((end) => img.addEventListener(end, done, { once: true }))))
    if (late.length) await Promise.race([Promise.all(ends), new Promise((done) => setTimeout(done, 1500))])
    const names = own ? ownNames() : []
    const judge = (one) => {
      if (!isPortrait(one)) return { why: 'another kind of address' }
      if (!seen(one.el)) return { why: 'tiny or hidden' }
      if (one.el.matches('img') && (!one.el.complete || !one.el.naturalWidth)) return { why: 'not loaded' }
      return own ? ofProfile(one.el, own, names) : ofList(one.el, main)
    }
    const judged = pictures.map((one) => ({ ...one, ...judge(one) }))
    // One picture has an address for each size, which share its ID.
    const id = (src) => new URL(src).pathname.split('/profile-')[0]
    for (const one of judged)
      if (one.who && judged.some((other) => other.who === one.who && id(other.src) !== id(one.src))) one.why = 'several for one person'
    const found = new Map()
    for (const one of judged)
      if (one.who && !one.why && wide(one.el) > (found.has(one.who) ? wide(found.get(one.who).el) : 0)) found.set(one.who, one)
    return {
      page,
      found: [...found].map(([who, { src }]) => ({ profile: 'https://www.linkedin.com/in/' + who + '/', src })),
      judged: judged.map((one) => ({ why: one.why ?? 'fits', shape: shapeOf(one) })),
    }
  },
  read(from) {
    const out = []
    const open = document.body ? layers() : []
    first = new Set(open)
    for (const layer of open) {
      out.push('\n(open on top of the page)\n')
      walk(layer, out, layer)
    }
    if (open.length) out.push('\n(the page behind it)\n')
    if (document.body) walk(document.body, out)
    const text = out.join('').replace(/[ \t]*\n\s*/g, '\n').trim()
    const next = from + size
    return { url: location.href, title: document.title, text: text.slice(from, next), next: next < text.length ? next : null }
  },
  /** What a control is, for the app to decide on. Both of its names count. */
  describe(ref) {
    const el = find(ref)
    if (!el) return null
    const button = el.closest('button,input') ?? el
    const link = el.closest('a[href]')
    const page = (url) => url.split('#')[0]
    return {
      role: roleOf(el),
      names: [nameOf(el), tidy(el.innerText), pressed(el) ? el.value : ''].filter(Boolean),
      href: link?.href ?? null,
      leaves: !!link && /^https?:/.test(link.href) && page(link.href) !== page(location.href),
      newTab: !!link?.target && link.target !== '_self',
      submits: !!button.form && (button.type === 'submit' || button.type === 'image') &&
        !button.matches('[aria-haspopup],[aria-expanded],[role=combobox],[role=option]'),
      posts: (button.form?.method ?? '') === 'post',
      typed: typed(el) && !pressed(el),
      menu: hasMenu(el),
    }
  },
  field(ref) {
    const el = find(ref)
    if (!el) return null
    return {
      name: nameOf(el),
      value: typed(el) ? written(el) : 'value' in el && !el.matches('button,li') ? el.value : el.innerText,
      ...(el.type === 'file' ? { value: '', files: [...el.files].map((file) => file.name) } : {}),
      ...('checked' in el ? { checked: el.checked } : {}),
      ...(el.matches('input[role=combobox]') ? { shown: shownBy(el) } : {}),
    }
  },
  /** Whether a field holds exactly this text: no line, space or sign more or less. */
  holds(ref, value) {
    const el = find(ref)
    return !!el && typed(el) && same(el, value)
  },
  markup(ref) {
    const el = find(ref)
    return el && { html: el.outerHTML, body: el.innerText }
  },
  press(ref) {
    const el = find(ref)
    awaited = hasMenu(el) && el.getAttribute('aria-expanded') !== 'true' ? new Set(layers()) : null
    el.scrollIntoView({ block: 'center' })
    const init = { bubbles: true, cancelable: true, composed: true, view: window }
    for (const kind of ['pointerdown', 'mousedown', 'pointerup', 'mouseup'])
      el.dispatchEvent(new (kind.startsWith('pointer') ? PointerEvent : MouseEvent)(kind, init))
    el.click()
  },
  /** Says what the app still has to do: type the text, or nothing. */
  set(ref, value) {
    const el = find(ref)
    if (!el || !typed(el) || pressed(el) || el.type === 'file' || el.disabled || el.readOnly) return 'refused'
    el.scrollIntoView({ block: 'center' })
    if (el.matches('input[type=checkbox],input[type=radio]')) {
      if (el.checked !== (value !== 'off')) el.click()
      return 'done'
    }
    if (el.matches('select')) {
      const option = [...el.options].find((o) => tidy(o.label) === tidy(value) || o.value === value)
      if (!option) return 'refused'
      el.value = option.value
      change(el)
      return 'done'
    }
    if (!blank(el)) return same(el, value) ? 'done' : 'filled'
    el.focus()
    if (!el.isContentEditable && !el.matches('textarea,input[type=text],input[type=email],input[type=tel],input[type=url],input[type=search],input[type=number]')) {
      el.value = value
      change(el)
      return 'done'
    }
    return 'type'
  },
}
})()`
