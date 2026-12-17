// Use a visible locator for the application form in the bound browser tab.
// The result contains labels, option text and required flags. It is suitable
// for the local Job Applier capture field or the generated CLI's standard input.
export function readApplicationForm(root) {
  const doc = root.ownerDocument
  const win = doc.defaultView
  const privateText =
    /[\w.+-]+@[\w.-]+\.[a-z]{2,}|(?:\+\d{1,3}[- .]?)?(?:\d[- .()]?){9,15}|\b[A-Za-z0-9_.-]{64,}\b/gi
  const clean = (text) =>
    (text || '').replace(privateText, '[redacted]').replace(/\s+/g, ' ').trim()
  const url = new URL(doc.URL)
  if (url.protocol !== 'https:' || url.username || url.password)
    throw new Error('Identify the employer’s HTTPS form first.')
  const allowedParams = new URLSearchParams()
  for (const [name, value] of url.searchParams) {
    if (/^(gh_jid|jobId|job_id|requisitionId)$/i.test(name) && /^\d{1,24}$/.test(value))
      allowedParams.set(name, value)
  }
  url.search = allowedParams.toString()
  url.hash = ''
  const segments = url.pathname.split('/')
  url.pathname = segments
    .map((segment, index) => {
      let decoding = segment
      try {
        decoding = decodeURIComponent(segment)
      } catch {
        /* Leave an invalid encoding literal for redaction. */
      }
      if (
        /^(auth|oauth|session|token|secret|verify|invite|signed)\b/i.test(segments[index - 1] || '')
      )
        return '[redacted]'
      return /[\w.+-]+@[\w.-]+\.[a-z]{2,}|\b[A-Za-z0-9_.-]{64,}\b/i.test(decoding)
        ? '[redacted]'
        : segment
    })
    .join('/')

  const selector =
    'input,select,textarea,[role="combobox"],[role="textbox"],[role="checkbox"],[role="radio"]'
  const visible = (el) =>
    !!el &&
    !el.closest('[hidden],[aria-hidden="true"]') &&
    win.getComputedStyle(el).visibility !== 'hidden' &&
    el.getClientRects().length > 0
  const controls = Array.from(root.querySelectorAll(selector)).filter((control) => {
    if (['button', 'submit', 'reset', 'image', 'hidden'].includes(control.type)) return false
    if (control.type === 'file') {
      return (
        visible(control) ||
        [...(control.labels || [])].some(visible) ||
        visible(control.parentElement?.querySelector('button,[role="button"],label'))
      )
    }
    if (
      control.matches('[role]') &&
      !control.matches('input,select,textarea') &&
      control.querySelector('input:not([type="hidden"]),select,textarea')
    )
      return false
    return visible(control)
  })
  const labelText = (node) => {
    if (!node) return ''
    const clone = node.cloneNode(true)
    clone
      .querySelectorAll(
        'input,select,textarea,[contenteditable],script,style,[hidden],[aria-hidden="true"],[aria-live]',
      )
      .forEach((item) => item.remove())
    return clean(clone.textContent)
  }
  const ariaText = (node) => {
    const ids = (node.getAttribute('aria-labelledby') || '').split(/\s+/)
    return ids
      .map((id) => labelText(doc.getElementById(id)))
      .filter(Boolean)
      .join(' ')
  }
  const label = (control) =>
    clean(control.getAttribute('aria-label')) ||
    ariaText(control) ||
    [...(control.labels || [])].map(labelText).filter(Boolean).join(' ') ||
    ''
  const fields = []
  const groups = new Map()
  for (const control of controls) {
    const role = control.getAttribute('role')
    const nativeKind =
      control.tagName === 'SELECT'
        ? control.multiple
          ? 'multiselect'
          : 'select'
        : control.tagName === 'TEXTAREA'
          ? 'textarea'
          : control.type
    const kind =
      role === 'combobox' ? 'select' : role === 'textbox' ? 'text' : role || nativeKind || 'other'
    const acceptedKind = [
      'text',
      'textarea',
      'email',
      'tel',
      'url',
      'number',
      'date',
      'select',
      'multiselect',
      'radio',
      'checkbox',
      'file',
    ].includes(kind)
      ? kind
      : 'other'
    const required = control.required === true || control.getAttribute('aria-required') === 'true'
    const title =
      kind === 'file'
        ? label(control).replace(/[^\s]+\.(?:pdf|docx?|png|jpg|jpeg|txt|rtf)\b/gi, '[file]') ||
          (/resume|cv/i.test(control.name)
            ? 'Résumé upload'
            : /cover.?letter/i.test(control.name)
              ? 'Cover letter upload'
              : 'File upload')
        : kind === 'password'
          ? 'Password'
          : label(control)
    const group = control.closest('fieldset,[role="group"],[role="radiogroup"]')
    const context = group
      ? ariaText(group) ||
        labelText(group.querySelector(':scope > legend')) ||
        clean(group.getAttribute('aria-label'))
      : ''
    const optionText = (option) => clean(option.getAttribute('aria-label')) || labelText(option)
    const nativeOptions =
      control.tagName === 'SELECT'
        ? Array.from(control.options)
            .filter((option) => !option.disabled && !option.hidden)
            .map(optionText)
        : []
    const listbox = doc.getElementById(control.getAttribute('aria-controls') || '')
    const visibleOptions =
      kind === 'select' && listbox && listbox.getClientRects().length > 0
        ? Array.from(listbox.querySelectorAll('[role="option"]')).map(optionText)
        : []

    if ((kind === 'radio' || kind === 'checkbox') && group && context && title) {
      const byKind = groups.get(group) || {}
      if (!groups.has(group)) groups.set(group, byKind)
      let item = byKind[kind]
      if (!item) {
        item = { label: context, kind: acceptedKind, required, context: '', options: [] }
        byKind[kind] = item
        fields.push(item)
      }
      item.required ||= required
      if (!item.options.includes(title)) item.options.push(title)
    } else {
      fields.push({
        label: title || `Unlabeled ${acceptedKind} field ${fields.length + 1}`,
        kind: acceptedKind,
        required,
        context,
        options: [...new Set([...nativeOptions, ...visibleOptions].filter(Boolean))],
      })
    }
  }
  if (!fields.length)
    throw new Error('No visible application fields found. Select the employer’s form.')
  return { url: url.href, fields }
}

export async function captureActiveApplicationForm(tab, formLocator) {
  return tab.playwright.locator(formLocator).evaluate(readApplicationForm)
}
