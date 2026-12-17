// Evidence is computed from the current narrative only. No annotations enter the saved letter.
'use strict'
const LetterCoverage = (() => {
  const clean = (s) => s.replace(/\s+/g, ' ').trim()
  const normalized = (s) =>
    clean(s)
      .toLowerCase()
      .replace(/[‘’]/g, "'")
      .replace(/[:.\s]+$/, '')
  const core =
    /^(?:(?:minimum |basic |key |essential |required |your |professional |candidate |job |role |skills and |skills & |minimum job |desired candidate )?(?:requirements|qualifications|experience|skills and experience|skills|qualifications and skills|requirements and qualifications)|what (?:we look for|we(?:'re| are) looking for|we (?:need|want) to see|you(?:'ll)? (?:need|bring)(?: to the table)?|it takes)|who you are|your (?:background|profile|experience)|must[ -]haves?|education and\/or experience|you may be a strong fit if you|how you operate|skills profile)$/
  const bonus =
    /^(?:nice[ -]to[ -]haves?|bonus(?: points.*)?|(?:additional )?(?:preferred|desirable|optional)(?: qualifications| experience| requirements| skills)?|we(?:'ll| will) be especially excited if you|ways to stand out.*|extra credit.*|what sets you apart)$/
  const stop =
    /^(?:why\b|how we work|what (?:success|we offer|you['’]ll do|you will do)|interviewing|benefits|perks|compensation|equal opportunity|about |physical |responsibilities|key responsibilities|total rewards|the role|how to apply|our offer|salary|[“"]friends of|apply now)/
  function collect(article) {
    const lines = []
    let nodes = []
    function end(list = false) {
      const text = clean(nodes.map((n) => n.data).join(''))
      if (text) lines.push({ nodes, text, list })
      nodes = []
    }
    function walk(node, inside = false) {
      if (node.nodeType === 3) {
        nodes.push(node)
        return
      }
      if (node.nodeType !== 1) return
      const item = node.tagName === 'LI'
      const boundary = item || (!inside && /^(P|DIV|H[1-6]|BR|UL|OL|HR)$/.test(node.tagName))
      if (boundary) end(inside)
      for (const child of node.childNodes) walk(child, item || inside)
      if (boundary) end(item)
    }
    walk(article)
    end()
    return lines
  }
  function extract(lines) {
    let group = '',
      listed = false,
      skills = false
    const seen = new Set(),
      results = []
    for (const line of lines) {
      const t = normalized(line.text)
      if (!line.list && t === 'skills' && results.length) {
        group = ''
        continue
      }
      if (!line.list && (core.test(t) || bonus.test(t))) {
        group = bonus.test(t) ? 'preferred' : 'core'
        skills = t === 'skills profile'
        listed = false
        continue
      }
      if (!line.list && (listed || stop.test(t))) {
        group = ''
        continue
      }
      if (!group) continue
      if (line.list) listed = true
      if (!line.list && (skills ? !line.text.includes(':') : line.text.endsWith(':'))) continue
      if (seen.has(t) || !t) continue
      seen.add(t)
      const optional =
        /would be (?:a |an )?(?:distinct )?(?:advantage|plus)|nice to have|^preferred\b/.test(t)
      results.push({ ...line, group: optional ? 'preferred' : group, number: results.length + 1 })
    }
    return results
  }

  const action = /\b(?:i|we|my|our)\b/i
  const speculative =
    /\b(?:i['’]d|we['’]d|would love|i want|i hope|i plan|i intend|i would|i will|i could|i aspire|i aim|i expect|i['’]ll|i am interested|i['’]m interested|didn['’]t|haven['’]t|never|not|no longer|hasn['’]t|wasn['’]t|unable|lack|lacked|couldn['’]t|don['’]t|no experience|without experience|have yet to)\b|\?$/i
  const delivery =
    /\b(?:led|lead|leading|managed|manage|oversaw|owned|own|built|launched|shipped|delivered|secured|closed|developed|grew|took|designed|created|worked|translated|translating|responsible|ran|defined|evaluated|use|used|trained|coached|taken|translate|collaborated|partnered|scaled|implemented|reduced|increased)\b/i
  const words = (s) => normalized(s).match(/[a-z0-9]+/g) || []
  const stopWords = new Set(
    'hands tools systems environments environment capabilities projects engineering complex software customer customers technical approach leadership commercial part process processes having during several level impact record decisions this that have with your from across more role work working experience ability demonstrated ability strong skills background knowledge successful track record proven success team years like very their will where building product products management excellent business including within into understanding able such using what used would delivering comfortable specific other multiple company teams first ability'.split(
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
    const leader = find(
      /(?:head of product|product (?:director|lead)|(?:led|lead|own|manage)\b.{0,55}\b(?:product|roadmap|team))/i,
    )
    const technical = find(
      /(?:engineers?|engineering).{0,85}(?:data|api|ai |models?|systems?|integration)|(?:agent|data|api|model|system).{0,75}(?:engineering|engineers?)/i,
    )
    const execution = find(
      /(?:launch|revenue|shipped|deliver|grew|reduced|increased|paid .*pilots?)/i,
    )
    const founded = find(/\b(?:co[- ]?)?founder\b|\bi (?:co-)?founded\b/i, valid)
    if (
      /^(?:have led product for|have substantial hands-on experience managing).*b2b enterprise software/.test(
        t,
      )
    ) {
      const enterprise = find(
        /\b(?:enterprise (?:software|platform|customers?|pilots?|clients?)|b2b|saas)\b/i,
      )
      const built = find(/\b(?:software|platform|saas|api|applications?)\b/i)
      return enterprise &&
        leader &&
        built &&
        (leader.para === built.para || leader.para === enterprise.para)
        ? yes(leader, built, enterprise)
        : some(
            'Show product ownership for software sold to enterprise customers.',
            leader,
            enterprise,
            built,
          )
    }
    const pm = t.match(
      /directly manag(?:ed|ing) (?:at least )?(\d+|one|two|three|four|five|six|seven|eight|nine|ten) (?:product managers|pms)/,
    )
    const number = (s) =>
      Number(s) ||
      'zero one two three four five six seven eight nine ten'.split(' ').indexOf(s.toLowerCase())
    if (pm) {
      const management = find(
        /\b(?:managed|supervised|coached|mentored)\b.{0,50}\b(?:product managers?|pms)\b/i,
      )
      const direct = claims.find((s) => {
        const m = s.quote.match(
          /directly (?:managed|supervised)(?: and \w+)? (\d+|one|two|three|four|five|six|seven|eight|nine|ten) (?:product managers?|pms)\b/i,
        )
        return m && number(m[1]) >= number(pm[1])
      })
      return direct
        ? yes(direct)
        : some('Specify the number of direct PM reports and meet the stated minimum.', management)
    }
    if (/hands-on.*discovery.*(?:requirements|prioritiz)/.test(t)) {
      const specs = find(
        /(?:writing|wrote|refin|translat|defin).{0,60}(?:requirements|specifications|specs)/i,
      )
      const discovery = find(
        /(?:led|conducted|ran|run|lead) .{0,30}discovery|interviewed .{0,25}(?:users|customers)/i,
      )
      const trade = find(/prioriti[sz]|trade-?offs?|chose .+ over /i)
      const eng = find(/engineer/i)
      const gaps = [
        !specs && 'writing requirements',
        !discovery && 'running discovery',
        !trade && 'prioritizing trade-offs',
        !eng && 'working with Engineering',
      ].filter(Boolean)
      return gaps.length
        ? some(
            'Add evidence of ' + new Intl.ListFormat('en').format(gaps) + '.',
            specs,
            discovery,
            trade,
            eng,
          )
        : yes(specs, discovery, trade, eng)
    }
    if (/(?:owned|led).*delivery across multiple (?:squads|product areas)/.test(t)) {
      const squads = find(
        /(?:led|leading|owned|managed|oversaw|ran|manage|own)\b.{0,75}\b(?:[2-9]|\d{2,}|multiple|two|three|four|five|six|several) (?:engineering teams|squads|products|product areas)\b/i,
      )
      return squads
        ? yes(squads)
        : some(
            'Show direct responsibility across several squads or products.',
            find(/squads|engineering teams|product areas/i),
          )
    }
    if (/judgment.*incomplete information/.test(t)) {
      const uncertain = find(/incomplete|uncertain|limited data|ambigu|little data/i, valid)
      const decision = find(/\b(?:chose|decided|prioriti[sz]ed|deferred|cut|cancelled)\b/i, valid)
      return decision && uncertain && decision.para === uncertain.para
        ? yes(uncertain, decision)
        : some('Give a decision you made with incomplete evidence.', decision, uncertain)
    }
    if (/ai-forward|actively use ai in your work/.test(t)) {
      const practice = find(
        /(?:use|used|using|built|automated).{0,50}(?:ai|llm|claude|chatgpt|copilot|codex)\b.{0,70}(?:prototype|discovery|specification|research|prioriti|analysis|customer interviews|testing)/i,
      )
      const ai = find(/\b(?:ai agents?|ai systems?|llms?|models?|ai product|machine learning)\b/i)
      return practice && ai
        ? yes(practice, ai)
        : some(
            'Show how you personally use AI in product development as well as building AI products.',
            practice,
            ai,
          )
    }
    if (/communicat.*writing.*conversation/.test(t)) {
      const written = find(
        /(?:wrote|authored|drafted|published) .{0,45}(?:brief|memo|spec|plan|paper|proposal)/i,
        valid,
      )
      const spoken = find(/presented|facilitated|spoke to|briefed|led .{0,30}workshop/i, valid)
      return written && spoken
        ? yes(written, spoken)
        : some('Give examples of written and spoken communication.', written, spoken)
    }
    if (/ownership,? pace and reliability/.test(t)) {
      const pace = find(/(?:in|within|over|under) (?:\d+|\w+) (?:weeks|months|days)\b/i)
      const reliability = find(
        /on time|on schedule|met .{0,18}deadlines|every (?:month|week|sprint)|consistently delivered/i,
      )
      return pace && leader && reliability
        ? yes(leader, pace, reliability)
        : some(
            'Show a delivery timeline and how you consistently met commitments.',
            pace,
            reliability,
          )
    }
    if (/(?:founder|founding pm).*ownership/.test(t)) {
      return founded && execution
        ? yes(founded, execution)
        : some('Pair founding responsibility with a concrete result.', founded)
    }
    if (/technically strong.*engineers.*(?:apis|systems)/.test(t)) {
      const trade = find(/trade-?offs?|chose .+ over |decided .+ because/i, valid)
      const api = find(/\bapis?\b/i)
      return technical && trade && api
        ? yes(technical, trade, api)
        : some(
            'Give an engineering trade-off involving data, APIs or AI workflows.',
            technical,
            trade,
            api,
          )
    }
    if (/learned product craft/.test(t)) {
      const craft = find(/learned .{0,40}product|trained .{0,30}product|mentored by/i, valid)
      return craft ? yes(craft) : some('Describe where and how you learned product craft.')
    }
    if (/early-stage.*(?:scale|scaling)/.test(t)) {
      const scale = find(
        /(?:scaled|grew|expanded|hired|built out).{0,45}(?:product team|product org|pm team|product function)/i,
      )
      return founded && scale
        ? yes(founded, scale)
        : some('Show how you scaled a product organization after its early stage.', founded, scale)
    }

    // Reusable criteria for product roles. Keep thresholds attached to their own
    // experience, not unrelated metrics such as headcount, revenue or launch dates.
    const years = t.match(/\b(\d+)\+? years?\b/)
    if (years) {
      const scope = /product management|managing products|product leader/.test(t)
        ? /product management|product leader|product manager|managing products|building (?:software )?products/i
        : null
      const duration = valid.find((s) => {
        const m = s.quote.match(/\b(\d+)\+? years? (?:of |in |as |spent )?([^.,;]+)/i)
        return (
          m &&
          Number(m[1]) >= Number(years[1]) &&
          (scope ? scope.test(m[2]) : [...terms(m[2])].some((w) => terms(t).has(w)))
        )
      })
      const compound = /including|\bwith\b|\band\b|,|\bat least .*at least\b/.test(t)
      if (duration && !compound) return yes(duration)
      const related = /manag.+(?:pms|product managers)/.test(t)
        ? find(/managed .{0,30}(?:product managers|pms)/i)
        : leader
      return some(
        'Check the stated years in the requested discipline and any additional conditions.',
        duration,
        related,
      )
    }
    if (/bachelor|master.s degree|ph\.?d\b|\bdegree\b|\b(?:bs|ms|mba)\b/.test(t)) {
      const degree = find(/\b(?:bachelor|master|degree|ph\.?d|bs|ms|mba)\b/i, valid)
      return some('Verify the credential, discipline or equivalent experience explicitly.', degree)
    }
    if (/european language|fluen(?:cy|t) (?:in )?(?:french|german|english)/.test(t)) {
      const lang = valid.find(
        (s) =>
          /\b(?:fluent|native|bilingual|proficient)\b/i.test(s.quote) &&
          (t.includes('european language')
            ? /french|german|italian|spanish|dutch|portuguese|polish/i.test(s.quote)
            : ['french', 'english', 'german'].every(
                (w) => !t.includes(w) || s.quote.toLowerCase().includes(w),
              )),
      )
      return lang ? yes(lang) : some('Name the language and your level.')
    }
    if (
      /managing and developing product leaders|building and leading product management teams|coaching (?:pms|product managers)/.test(
        t,
      )
    ) {
      const coach = find(
        /(?:coached|mentored|trained|developed).{0,45}(?:pm[s]?|product managers?|product leaders?)\b/i,
      )
      const team = find(
        /(?:led|managed|built|hired|grew).{0,45}(?:pms|product managers|product (?:management )?team|product leaders)\b/i,
      )
      const hired = find(
        /(?:built|hired|grew|recruited).{0,45}(?:pms|product managers|product (?:management )?team)/i,
      )
      if (t.includes('building'))
        return hired && team
          ? yes(hired, team)
          : some('Show how you built the team as well as leading it.', team)
      if (
        t.includes('product leaders') &&
        team &&
        !/product leaders|directors|heads of product/i.test(team.quote)
      )
        return some(
          'Clarify the seniority of the product staff you managed and developed.',
          team,
          coach,
        )
      return coach && team
        ? yes(team, coach)
        : some('Show responsibility for managing and developing PMs.', coach, team)
    }
    const zero = find(
      /(?:first (?:prototype|customer|revenue)|zero to|from scratch|0.to.1|idea to|concept to)/i,
    )
    if (/0.to.1|0→1|zero to one|from an early stage|from scratch/.test(t)) {
      const enterprise = find(/enterprise|b2b/i)
      const needsEnterprise = /enterprise|b2b/.test(t)
      const needsAI = /\bai\b/.test(t)
      const early = zero || founded
      if (
        zero &&
        (!needsEnterprise || enterprise?.para === zero.para) &&
        (!needsAI || /\bai\b/i.test(zero.quote)) &&
        !/commercial scale|particularly|leadership/.test(t)
      )
        return yes(zero)
      return some(
        'Connect the early product work to the specific market and stage requested.',
        early,
        needsEnterprise && enterprise,
      )
    }
    const regulated = find(
      /pharma(?:ceutical)?|gxp|clinical|medical device|regulat(?:ed|ory)|life sciences|biotech/i,
    )
    if (
      /(?:prior experience within|experience (?:in|with)).*(?:regulated|life sciences technology|medical devices)/.test(
        t,
      ) &&
      /\bor\b/.test(t) &&
      regulated
    ) {
      return yes(regulated)
    }
    if (
      /(?:healthcare|pharma|life sciences).*(?:experience|expertise)|(?:working knowledge|experience).*(?:gxp|pharma|life sciences)/.test(
        t,
      ) &&
      regulated
    ) {
      if (!/particularly|including|knowledge|expertise|clinical trials|gxp|privacy/.test(t))
        return yes(regulated)
      return some('Show the specific regulated setting and processes the post mentions.', regulated)
    }
    const aiWork = find(
      /ai (?:agents|systems|products?|capabilities)|machine learning|\bllms?\b|language model|multimodal model/i,
    )
    if (
      /incorporating .*machine learning|shipping ai-powered|delivering (?:agentic ai|ai-powered)|delivery of llm/.test(
        t,
      )
    ) {
      const built = find(
        /(?:built|implemented|shipped|launched|delivered|integrated|developed|deployed|took|taken).{0,85}(?:machine learning|\bai\b|llm|language model|multimodal model)/i,
      )
      if (
        built &&
        (!/llm/.test(t) || /llm|language model/i.test(built.quote)) &&
        (!/ship|deliver/.test(t) ||
          /shipped|launched|delivered|deployed|revenue/i.test(built.quote))
      )
        return yes(built)
      return some('Specify the AI capability and how it reached users.', aiWork || built)
    }
    if (
      /(?:strong|deep) product management background|multiple workstreams|multiple (?:squads|teams)/.test(
        t,
      )
    ) {
      const multiple = find(
        /(?:leading|managed|led|owned|oversaw).{0,50}(?:two|three|four|[2-9]|multiple) (?:engineering teams|teams|squads|products|workstreams)/i,
      )
      if (/multiple/.test(t))
        return multiple && !/decision|trade-?off/.test(t)
          ? yes(multiple)
          : some('Describe a delivery decision across those teams.', multiple)
      const data = find(/roadmap.{0,60}(?:analytics|apis|data)/i)
      return data && multiple
        ? yes(data, multiple)
        : some('Give an example of owning product direction and delivery.', data, multiple, leader)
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
    if (
      !constrained &&
      allTerms &&
      best.shared.length >= 2 &&
      /\b(?:led|managed|created|built|ran|designed|developed|shipped|launched|delivered|owned|implemented|integrated|deployed|scaled|conducted)\b/i.test(
        best.s.quote,
      )
    )
      return yes(best.s)
    return some('Related wording found. Check the full qualification before counting it.', best.s)
  }
  function analyze(items, text) {
    const parts = sentences(text)
    return items.map((r) => ({ ...r, ...evaluate(r, parts) }))
  }
  return { collect, extract, analyze, sentences }
})()
export default LetterCoverage
