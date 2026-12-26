// What each assistant is called and where its Mac app is. Plain data, so that nothing outside
// this folder has to name a provider.
export type AssistantApp = {
  /** The provider's ID. */
  id: string
  /** The product name people know. */
  name: string
  /** Names another program or bundle, for tests and development. */
  override: string
  /** Where the program is. `~` is the person's home folder. */
  paths: readonly string[]
  download: string
  /** What wakes the main thread: a scheduled heartbeat it sets up, or the desktop plugin. */
  wokenBy: 'heartbeat' | 'plugin'
  /** The variable that holds the thread's ID inside that assistant's own shell. */
  threadVariable: string
  /** Whether mail, LinkedIn and form filling run on it. */
  automation: boolean
}

const codexProgram =
  'ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex' as const

export const chatGptApp: AssistantApp = {
  id: 'codex',
  name: 'ChatGPT',
  override: 'JOB_APPLIER_CODEX_BIN',
  paths: [`/Applications/${codexProgram}`, `~/Applications/${codexProgram}`],
  download: 'https://chatgpt.com/download',
  wokenBy: 'heartbeat',
  threadVariable: 'CODEX_THREAD_ID',
  automation: true,
}

export const claudeApp: AssistantApp = {
  id: 'claude',
  name: 'Claude',
  override: 'JOB_APPLIER_CLAUDE_APP',
  paths: ['/Applications/Claude.app', '~/Applications/Claude.app'],
  download: 'https://claude.com/download',
  wokenBy: 'plugin',
  threadVariable: 'CLAUDE_CODE_SESSION_ID',
  automation: false,
}

export const assistantApps: readonly AssistantApp[] = [chatGptApp, claudeApp]

/** The provider of runs saved before anyone could choose. */
export const providerBeforeChoice = chatGptApp.id
