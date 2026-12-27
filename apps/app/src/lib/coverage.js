// Evidence is computed from the current narrative only. No annotations enter the saved letter.
'use strict'
const LetterCoverage = (() => {
  const clean = (s) => s.replace(/\s+/g, ' ').trim()
  const normalized = (s) =>
    clean(s)
      .toLowerCase()
      .replace(/[‘’]/g, "'")
      .replace(/[:.\s]+$/, '')
  const action = /\b(?:i|we|my|our)\b/i
  const speculative =
    /\b(?:i['’]d|we['’]d|would love|i want|i hope|i plan|i intend|i would|i will|i could|i aspire|i aim|i expect|i['’]ll|i am interested|i['’]m interested|didn['’]t|haven['’]t|never|not|no longer|hasn['’]t|wasn['’]t|unable|lack|lacked|couldn['’]t|don['’]t|no experience|without experience|have yet to)\b|\?$/i
  // Verbs of finished work in any trade, then the weaker ones that only point to it.
  const done =
    'led managed oversaw owned built launched shipped delivered created ran designed developed implemented integrated deployed scaled conducted secured closed grew defined evaluated trained coached taught mentored supervised coordinated organized planned treated administered assessed cared installed repaired maintained tested inspected wired assembled operated prepared served sold negotiated audited reconciled wrote researched analyzed reduced increased improved'
  const pointing =
    'lead leading manage own took taken worked responsible use used translate translated translating collaborated partnered assisted supported handled completed'
  const verbs = (list) => new RegExp('\\b(?:' + list.replaceAll(' ', '|') + ')\\b', 'i')
  const achieved = verbs(done)
  const delivery = verbs(done + ' ' + pointing)
  const words = (s) => normalized(s).match(/[a-z0-9]+/g) || []
  const stopWords = new Set(
    'hands tools environments environment capabilities projects complex approach part process processes having during several level impact record decisions this that have with your from across more role work working experience ability demonstrated ability strong skills background knowledge successful track record proven success team years like very their will where building excellent business including within into understanding able such using what used would delivering comfortable specific other multiple company teams first ability minimum least must have'.split(
      ' ',
    ),
  )
  function terms(s) {
    return new Set(
      words(s)
        .filter((w) => w.length >= 3 && !stopWords.has(w))
        .map((w) => w.replace(/(?:ing|ed|s)$/, '')),
    )
  }
  const segmenter = new Intl.Segmenter('en', { granularity: 'sentence' })
  function sentences(text) {
    const result = []
    for (const part of text.matchAll(/[^\n]+/g)) {
      const segments = segmenter.segment(part[0])
      for (const { segment, index } of segments) {
        const quote = segment
          .trim()
          .split(/, (?:and|but) (?=I (?:would|will|hope|want|plan)\b)/i)[0]
        if (!quote) continue
        const start = part.index + index + segment.indexOf(quote)
        result.push({ quote, start, end: start + quote.length, para: part.index })
      }
    }
    return result
  }

  // Each test returns exact sentences. Compound requests need all the listed signals.
  function evaluate(req, all) {
    const t = normalized(req.text)
    const valid = all.filter((s) => !speculative.test(s.quote) && action.test(s.quote))
    const claims = valid.filter((s) => delivery.test(s.quote))
    const find = (pattern, haystack = claims) => haystack.find((s) => pattern.test(s.quote))
    const result = (status, reason, ...refs) => ({
      status,
      reason,
      refs: [...new Set(refs.filter(Boolean))].sort((a, b) => a.start - b.start),
    })
    const yes = (...refs) =>
      result('covered', 'The highlighted passage gives direct evidence.', ...refs)
    const some = (why, ...refs) =>
      refs.some(Boolean) ? result('partial', why, ...refs) : result('missing', why)
    const number = (s) =>
      Number(s) ||
      'zero one two three four five six seven eight nine ten'.split(' ').indexOf(s.toLowerCase())
    const count = '(\\d+|one|two|three|four|five|six|seven|eight|nine|ten)'
    const people = t.match(
      new RegExp('directly (?:manag|supervis)(?:ed|ing) (?:at least )?' + count + '\\+? (.+)'),
    )
    if (people) {
      const wanted = terms(people[2])
      const same = (text) => [...wanted].every((w) => terms(text).has(w))
      const report = new RegExp(
        'directly (?:managed|supervised)(?: and \\w+)? ' + count + ' ([^.,;]+)',
        'i',
      )
      const direct = claims.find((s) => {
        const m = s.quote.match(report)
        return m && number(m[1]) >= number(people[1]) && same(m[2])
      })
      return direct
        ? yes(direct)
        : some(
            'Specify the number of direct reports and meet the stated minimum.',
            claims.find(
              (s) => /\b(?:managed|supervised|coached|mentored)\b/i.test(s.quote) && same(s.quote),
            ),
          )
    }
    // Years count only for the requested experience, not beside an unrelated number.
    const years = t.match(/\b(\d+)\+? years?\b/)
    if (years) {
      const field = [...terms(t)].filter((w) => !/^\d+$/.test(w))
      const spans = valid.flatMap((s) => {
        const m = s.quote.match(/\b(\d+)\+? years? (?:of |in |as |spent )?([^.,;]+)/i)
        const shared = m ? field.filter((w) => terms(m[2]).has(w)).length : 0
        return shared ? [{ s, shared, long: Number(m[1]) >= Number(years[1]) }] : []
      })
      const full = spans.find(({ shared, long }) => long && shared === field.length)
      const compound = /including|\bwith\b|\band\b|,|\bat least .*at least\b/.test(t)
      return full && !compound
        ? yes(full.s)
        : some(
            'Check the stated years in the requested discipline and any additional conditions.',
            (full ?? spans[0])?.s,
          )
    }
    const credential =
      /\b(?:bachelor|master.s degree|ph\.?d|degree|bs|ms|mba|licen[cs]ed?|certified|certifications?|certificate)\b/i
    if (credential.test(t))
      return some(
        'Verify the credential, discipline or equivalent experience explicitly.',
        find(credential, valid),
      )
    const languages =
      'english french german italian spanish portuguese dutch polish swedish danish norwegian finnish czech greek romanian hungarian ukrainian russian turkish arabic hebrew hindi urdu bengali chinese mandarin cantonese japanese korean vietnamese tagalog'.split(
        ' ',
      )
    const asked = languages.filter((language) => t.includes(language))
    const european = t.includes('european language')
    if (european || (asked.length && /fluen|proficien|native|bilingual|speak|language/.test(t))) {
      const lang = valid.find((s) => {
        const quote = s.quote.toLowerCase()
        return (
          /\b(?:fluent|native|bilingual|proficient)\b/.test(quote) &&
          (european
            ? languages.slice(1, 16).some((language) => quote.includes(language))
            : asked.every((language) => quote.includes(language)))
        )
      })
      return lang ? yes(lang) : some('Name the language and your level.')
    }

    // General postings: surface weaker lexical matches for review. Avoid inferring
    // credentials, seniority, or experience from a title or a single keyword.
    const expected = terms(t)
    if (!expected.size) return some('Check the full requirement manually.')
    const ranked = claims
      .map((s) => {
        const actual = terms(s.quote)
        const shared = [...expected].filter((w) => actual.has(w))
        return { s, shared }
      })
      .sort((a, b) => b.shared.length - a.shared.length)
    const best = ranked[0]
    if (
      !best ||
      !best.shared.length ||
      (best.shared.length === 1 && (best.shared[0].length < 6 || expected.size > 5))
    )
      return some('No specific example found in the letter.')
    const constrained =
      /\b(?:years?|degree|bachelor|master|phd|certification|citizenship|fluency|required)\b|\d/.test(
        t,
      )
    const allTerms = best.shared.length === expected.size
    if (!constrained && allTerms && best.shared.length >= 2 && achieved.test(best.s.quote))
      return yes(best.s)
    return some('Related wording found. Check the full qualification before counting it.', best.s)
  }
  function analyze(items, text) {
    const parts = sentences(text)
    return items.map((r) => ({ ...r, ...evaluate(r, parts) }))
  }
  return { analyze, sentences }
})()
export default LetterCoverage
