import type { QueryClient } from '@tanstack/react-query'

type View = { state: string; count: number; sourceHash: string }
type Shown = { status: string; sourceHash: string }

/** The page follows a reading that anybody started, and notices one that starts later. */
export const followEvery = (view?: Pick<View, 'state'>) =>
  view?.state === 'working' ? 2500 : 10_000

/** Whether the requirements on the page are older than what is saved. */
export const outdated = (view?: View, shown?: Shown) =>
  !!view &&
  !!shown &&
  (view.sourceHash !== shown.sourceHash ||
    (view.state === 'done' && view.count > 0 && shown.status !== 'ready'))

/** All that is made from the posting or its requirements. */
export const reloadRequirements = (client: QueryClient, jobId: string) =>
  Promise.all(
    ['requirements', 'archive', 'outline', 'workflow-requirements'].map((name) =>
      client.invalidateQueries({ queryKey: [name, jobId] }),
    ),
  )
