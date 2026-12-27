import { z } from 'zod'

/** The one entry in the person's Codex settings that belongs to Job Applier. */
export const ourServer = 'job-applier'

export type Servers = Record<string, Record<string, unknown>>
/** Asks the app-server of one turn. */
type Ask = (method: string, params: unknown) => Promise<unknown>

/**
 * Thread settings that turn off the person's MCP servers for one turn, ours above all: a page or a
 * message the turn reads could otherwise reach the app's tools. Thread settings are merged into the
 * person's own, so each server is turned off by name. Ours has a command here because an entry
 * without one is an error when the person has not connected it.
 */
export async function serversOff(ask: Ask, keep: readonly string[] = []) {
  const read = (await ask('config/read', {}).catch(() => null)) as {
    config?: { mcp_servers?: Servers }
  } | null
  const names = Object.keys(read?.config?.mcp_servers ?? {}).filter((name) => !keep.includes(name))
  return {
    ...Object.fromEntries(names.map((name) => [name, { enabled: false }])),
    [ourServer]: { command: '/usr/bin/false', enabled: false },
  }
}

const Status = z.object({
  data: z.array(
    z.object({
      name: z.string(),
      runtimeStatus: z.string().nullish(),
      tools: z.record(z.string(), z.unknown()).optional(),
    }),
  ),
})
/**
 * Whether the thread that was just started is without our tools, by the app-server's own account.
 * Anything it does not say plainly counts as no, so that no turn starts on a guess.
 */
export async function withoutOurTools(ask: Ask, threadId: string): Promise<boolean> {
  const { data } = Status.safeParse(
    await ask('mcpServerStatus/list', { threadId, serverName: ourServer }).catch(() => null),
  )
  return !!data?.data
    .filter(({ name }) => name === ourServer)
    .every(
      ({ runtimeStatus, tools }) =>
        runtimeStatus?.toLowerCase() === 'disabled' && !Object.keys(tools ?? {}).length,
    )
}
