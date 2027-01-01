import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseSync } from 'oxc-parser'

// @shadcn/lint checks component styling. Check control ownership separately.
// Native form containers are semantic. Interactive descendants must come from blocks.
const controls = new Set(
  'button input textarea select option optgroup label details summary dialog a area progress meter output'.split(
    ' ',
  ),
)
const interactiveRole =
  /^(button|checkbox|combobox|link|listbox|menuitem|option|radio|slider|spinbutton|switch|tab|textbox|treeitem)$/
const dialog = /^(alert|prompt|confirm)$/
const event =
  /^on(Click|DoubleClick|Key|MouseDown|MouseUp|PointerDown|PointerUp|TouchStart|Input|Change|Drag|Drop)/
function check(file, source) {
  const { program, errors } = parseSync(file, source)
  assert.deepEqual(
    errors.map((e) => e.message),
    [],
    file,
  )
  const shared = new Set(),
    links = new Set()
  const violations = []
  for (const item of program.body) {
    if (item.type !== 'ImportDeclaration') continue
    const path = item.source.value
    for (const s of item.specifiers) {
      if (path.startsWith('@project/blocks/ui/')) shared.add(s.local.name)
      if (s.imported?.name === 'Link') links.add(s.local.name)
    }
    if (path.startsWith('@radix-ui/') || path === 'radix-ui') report(item, path)
  }
  function report(node, reason) {
    violations.push(file + ':' + source.slice(0, node.start).split('\n').length + ' ' + reason)
  }
  function visit(node, parent) {
    if (!node || typeof node !== 'object') return
    if (node.type === 'JSXElement') {
      const tag = node.openingElement.name.name
      const attrs = node.openingElement.attributes
      const slot =
        shared.has(parent?.name.name) &&
        parent.attributes.some(
          (a) => a.name?.name === 'asChild' && (!a.value || a.value.expression?.value === true),
        )
      const native = typeof tag === 'string' && /^[a-z]/.test(tag)
      const actionable = attrs.some((a) => {
        const key = a.name?.name
        return (
          event.test(key) ||
          key === 'contentEditable' ||
          key === 'tabIndex' ||
          key === 'controls' ||
          (key === 'role' && interactiveRole.test(a.value?.value ?? a.value?.expression?.value))
        )
      })
      if ((links.has(tag) || tag === 'a') && slot) {
        /* The shadcn slot owns this link. */
      } else if (links.has(tag) || controls.has(tag) || (native && actionable))
        report(node, '<' + tag + '>')
      for (const attr of attrs) visit(attr)
      for (const child of node.children) visit(child, node.openingElement)
      return
    }
    if (node.type === 'CallExpression') {
      const { callee, arguments: args } = node
      const name = callee.property?.name ?? callee.name
      if (name === 'createElement' && controls.has(args[0]?.value))
        report(node, 'createElement(' + args[0].value + ')')
      if (
        dialog.test(name) &&
        (!callee.object || ['window', 'globalThis'].includes(callee.object.name))
      )
        report(node, name)
    }
    if (
      node.type === 'AssignmentExpression' &&
      node.left.property?.name === 'contentEditable' &&
      node.right.value === 'plaintext-only'
    )
      report(node, 'imperative editor')
    for (const child of Object.values(node)) visit(child)
  }
  visit(program)
  return violations
}

void test('the app uses shared shadcn controls throughout', async () => {
  const root = new URL('../src/', import.meta.url)
  const files = Array.from(
    new Bun.Glob('**/*.{ts,tsx,js,jsx}').scanSync(Bun.fileURLToPath(root)),
  ).filter((f) => !f.startsWith('paraglide/') && !f.endsWith('.gen.ts'))
  assert.ok(files.includes('pages/HomePage.tsx'))
  const checks = await Promise.all(
    files.map(async (file) => check(file, await Bun.file(new URL(file, root)).text())),
  )
  assert.deepEqual(checks.flat(), [])
})

void test('the guard catches unowned controls and accepts shadcn link composition', () => {
  const source = `import {Button} from '@project/blocks/ui/button'
 import {Link} from '@tanstack/react-router'
 const controls=<><Button asChild><Link to="/"/></Button><Link to="/"/><button/><div onClick={go}/><details/><input/><span role="button"/><option/></>
 window.confirm('Leave?');document.createElement('a')`
  assert.equal(check('example.tsx', source).length, 9)
})

// The owner asked for this twice. The job picker says the company on hover and in its list.
void test('the header does not show the company of the open job', async () => {
  const shell = await Bun.file(new URL('../src/components/AppShell.tsx', import.meta.url)).text()
  assert.match(shell, /<header/)
  assert.doesNotMatch(shell, /<CompanyLink|\{[^{}]*\.(company|client|employer)\}/)
  assert.match(shell, /title=\{named\}/)
})
