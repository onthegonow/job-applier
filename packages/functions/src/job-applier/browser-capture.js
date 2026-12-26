// Use in the Codex computer-use REPL with a bound LinkedIn Jobs tab.
// Inspect the current UI before using these selectors. The job card must be selected.
export const makeCollector = (jobs) => {
  const pw = jobs.playwright
  const items = new Map()
  const box = () => pw.getByRole('heading', { name: 'About the job', exact: true }).locator('../..')
  async function capture(expectedCompany, expectedTitle) {
    await box().waitFor({ state: 'visible', timeoutMs: 7000 })
    const button = box().getByTestId('expandable-text-button')
    if (
      (await button.count()) === 1 &&
      (await button.isVisible()) &&
      /more/i.test(await button.innerText({ timeoutMs: 2000 }))
    ) {
      await button.click({ timeoutMs: 3000 })
    }
    const item = await box().evaluate((el) => {
      let panel = el
      while (panel && !panel.querySelector('a[href*="/jobs/view/"]')) panel = panel.parentElement
      const link = Array.from(panel.querySelectorAll('a[href*="/jobs/view/"]')).find((a) =>
        a.innerText.trim(),
      )
      return {
        url: link.href.split('?')[0],
        title: link.innerText.trim(),
        header: panel.innerText
          .split('About the job')[0]
          .split('Job match')[0]
          .split('People you can reach out to')[0]
          .trim(),
        html: el.outerHTML,
        body: el.innerText,
      }
    })
    if (
      item.title !== expectedTitle ||
      !item.header.includes(expectedCompany) ||
      item.header.length > 1200 ||
      !item.header.includes(item.title) ||
      item.body.length < 300 ||
      /… more\s*$/.test(item.body) ||
      !/^https:\/\/www\.linkedin\.com\/jobs\/view\/\d+\/?$/.test(item.url)
    ) {
      throw Error('Check selected job, expanded description and heading before proceeding')
    }
    items.set(item.url, item)
    return [item.url, item.title, item.header.slice(-215), item.body.length]
  }
  async function submit(localTab) {
    if (
      !items.size ||
      !/^http:\/\/(?:127\.0\.0\.1|localhost):\d+\/(?:api\/)?scout\/intake\/[\w-]{32}$/.test(
        await localTab.url(),
      )
    ) {
      throw Error('Use the local one-time intake URL with a nonempty batch')
    }
    const form = localTab.playwright
    await form
      .getByRole('textbox', { name: 'Expanded postings' })
      .fill(JSON.stringify([...items.values()]), { timeoutMs: 15000 })
    await form.getByRole('button', { name: 'Save locally' }).click({ timeoutMs: 5000 })
    return (await form.domSnapshot()).slice(0, 200)
  }
  return { capture, submit, items }
}
