// Builds a release on this Mac, for when GitHub has no runner: `release:mac --local`. It runs the
// commands of `.github/workflows/build-mac.yml` and leaves the same two files. Change both together.
import { inNewCheckout } from './checkout.ts'

/** Builds `commit`, tests the app, and leaves the app and its manifest in `out`. */
export function buildHere(commit: string, out: string) {
  const bun = process.execPath
  inNewCheckout(commit, (_, step) => {
    step([bun, 'run', 'package:mac'])
    step([bun, 'test', './scripts/mac-app.test.ts'])
    step([bun, 'scripts/release/pack.ts', out])
  })
}
