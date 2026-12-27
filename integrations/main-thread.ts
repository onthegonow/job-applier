// What a main thread without the Claude plugin is told about the app's tools. The steps and the
// safety rules are the run-app skill's own text, so both assistants always follow the same ones.
import { readFileSync, writeFileSync } from 'node:fs'
import { pluginVersion } from '../packages/functions/src/providers/adapters/plugin-files.js'

const skill = new URL('./claude-desktop/skills/run-app/SKILL.md', import.meta.url)
const from = '1. Call `list_app_tools`'
const to = 'These tools are for this thread only.'

/** The shared part. It throws when the skill was reworded, so that nothing ships without it. */
export function sharedRules(text = readFileSync(skill, 'utf8')) {
  const [start, end] = [text.indexOf(from), text.indexOf(to)]
  if (start < 0 || end < start) throw new Error('The run-app skill lost its steps or its rules')
  return text.slice(start, end).trim()
}

export const mainThreadGuide =
  () => `You run Job Applier for the person through the tools of the \`job-applier\` server. The app does the work and keeps it going when this chat closes. The app's window and these tools show the same state.

${sharedRules()}

The scheduled check, every 15 minutes in the chosen main thread:

- Call \`poll_updates\`. It returns what is new, oldest first, and starts nothing.
- Tell the person what matters and leave out routine work. Stay quiet if nothing is new.
- When every update is handled, call \`acknowledge_updates\` with the last \`sequence\`. If \`more\` is true, poll again. Never acknowledge an update you did not see or could not handle.
- When something is new, the app may start the same check sooner with a message that begins “Scheduled check”. It comes from the app, not from the person.
- In a scheduled check, never call \`call_app_tool\`, \`bind_main_thread\` or \`release_main_thread\`. What needs doing waits for the person.

These tools are for this thread only. Never pass them to another agent. If they are missing, the person can connect them in Job Applier's setup.
`

/** The same text as a skill of the ChatGPT plugin. */
export const mainThreadSkill = () => `---
name: run-app
description: Runs Job Applier from the main thread with the app's own tools, and sets it up for a new person. Use when Job Applier was just installed or this thread just became or should become its main thread, for its scheduled check, or when asked what Job Applier is waiting for, what it is doing, to start, pause or restart its work, or to answer something it waits on.
---

${mainThreadGuide()}`

export { pluginVersion }
const version = /(?<="?version"?: ['"])\d+\.\d+\.\d+/

const at = (path: string) => new URL(path, import.meta.url)
/** What this file writes. A test fails until it was run. */
export const generated = (): [file: URL, text: string][] => [
  [at('./chatgpt-desktop/plugins/job-applier/skills/run-app/SKILL.md'), mainThreadSkill()],
  ...[
    './chatgpt-desktop/plugins/job-applier/plugin.json',
    './claude-desktop/.claude-plugin/plugin.json',
    './claude-desktop/scripts/tasks-server.mjs',
    './claude-desktop/scripts/job-applier.mjs',
  ].map((path): [URL, string] => [
    at(path),
    readFileSync(at(path), 'utf8').replace(version, pluginVersion),
  ]),
]
if (import.meta.main) for (const [file, text] of generated()) writeFileSync(file, text)
