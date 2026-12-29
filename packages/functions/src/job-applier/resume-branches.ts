import type { z } from 'zod'
import { ConflictError, NotFoundError } from '#pikku/error'
import { covers, pairs } from './resume-branch-match.js'
import type { CreateResumeBranchInput, ResumeBranches } from './resume-branches.schemas.js'
import { forkResume, mainsAndForks, type Services } from './resume-tree.js'
import { readTargets } from './search-targets.js'

/** The mains, and each suggested pair with the forks that cover it, by the main they belong to. */
async function load(services: Services) {
  const [targets, { mains, forks, names }] = await Promise.all([
    readTargets(services.kysely),
    mainsAndForks(services.kysely),
  ])
  const branches = pairs(targets).map((pair) => ({
    ...pair,
    forks: forks.filter(({ row }) => covers(row, pair, targets)),
  }))
  const missing = !targets.roles.length
    ? ('roles' as const)
    : !targets.industries.length
      ? ('industries' as const)
      : null
  return {
    mains,
    branches,
    missing,
    named: (id: string) => ({ id, displayName: names.get(id) ?? id }),
  }
}

export async function readResumeBranches(
  services: Services,
): Promise<z.infer<typeof ResumeBranches>> {
  const { mains, branches, missing, named } = await load(services)
  return {
    mains: mains.map(({ id }) => named(id)),
    missing,
    branches: branches.map(({ role, industry, forks }) => {
      // The first main is the default one, so its branch stands for those of the others.
      const fork = mains.flatMap(({ id }) => forks.find(({ main }) => main === id) ?? [])[0]
      const shown = fork ?? forks.at(0)
      return { role, industry, resume: shown ? named(shown.row.id) : null }
    }),
  }
}

/** Forks every main that has no résumé for the pair yet, so that a job's place still picks. */
export async function createResumeBranch(
  services: Services,
  { role, industry }: z.infer<typeof CreateResumeBranchInput>,
) {
  const { mains, branches } = await load(services)
  const branch = branches.find((each) => each.role === role && each.industry === industry)
  if (!branch)
    throw new NotFoundError(
      'This is not one of the suggested branches. readResumeBranches lists them, and saveSearchTargets changes the top roles and industries they come from.',
    )
  if (!mains.length)
    throw new ConflictError('There is no main résumé with text yet. Set one up first.')
  for (const main of mains) {
    if (branch.forks.some((fork) => fork.main === main.id)) continue
    const place = mains.length > 1 ? [main.location || main.region.toUpperCase()] : []
    const name = [...place, role, industry].join(' – ')
    await forkResume(services, { parent: main.id, label: 'role', name, role, industry })
  }
  return readResumeBranches(services)
}
