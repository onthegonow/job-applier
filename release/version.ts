/** `x.y.z` and nothing else. Versions are compared as numbers and only ever grow. */
export const versionPattern = /^(?:0|[1-9]\d*)(?:\.(?:0|[1-9]\d*)){2}$/

export function newerVersion(candidate: string, installed: string) {
  const current = installed.split('.').map(Number)
  const next = candidate.split('.').map(Number)
  const difference = next.findIndex((part, index) => part !== current[index])
  return difference !== -1 && next[difference]! > current[difference]!
}
