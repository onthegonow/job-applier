// Which Job Applier the assistants' plugin talks to: `dev` is the person's usual app and real
// data, `rc` is the release candidate. See docs/mac-release.md.
//   bun run plugin:target status
//   bun run plugin:target rc --session <id>   one chat only, before or while it works
//   bun run plugin:target <dev|rc>            every chat with no choice of its own
import { appOf, chooseApp, choices } from '../integrations/claude-desktop/scripts/job-applier.mjs'

const usage = 'Use: bun run plugin:target <dev|rc> [--session <id>] or bun run plugin:target status'

try {
  const [what, option, session, ...more] = process.argv.slice(2)
  const known = ['dev', 'rc', 'status'].includes(what ?? '')
  const forOne = option === '--session' && session
  if (!known || (option && !forOne) || more.length) throw new Error(usage)
  if (what !== 'status') chooseApp(what, session)
  if (session) {
    const { target, root } = appOf([session], { env: {} })
    console.log(`Chat ${session}: ${target} (${root})`)
  } else {
    const { everyChat, chats } = choices()
    console.log(`Every other chat: ${everyChat} (${appOf([], { env: {} }).root})`)
    for (const [id, target] of Object.entries(chats)) console.log(`Chat ${id}: ${target}`)
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : error)
  process.exit(1)
}
