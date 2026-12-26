import { z } from 'zod'
import { invitationLimit } from './outreach.schemas.js'
import { codexTurn } from './codex-client.js'
import { join, relative } from 'node:path'
import { tmpdir } from 'node:os'
import { jobApplierPaths, readPrivate, readJson, realPath } from './storage.js'

// Accept only a rendered LinkedIn portrait from the browser's asset export.
// Never store a signed CDN link or follow a worker-supplied path outside that export.
export function cachedPortrait(path?: string | null) {
  if (!path) return
  try {
    const root = realPath(join(tmpdir(), 'browser-use', 'assets'))
    const file = realPath(path)
    const key = relative(root, file)
    if (!/^[a-f0-9-]{36}\/[a-f0-9]{16}$/.test(key)) return
    const manifest = join(root, key.split('/')[0], 'manifest.json')
    if (realPath(manifest) !== manifest) return
    const asset = readJson<{ assets: { id: string; url: string; contentType: string }[] }>(
      manifest,
    ).assets.find((x) => x.id === key.split('/')[1])
    if (
      !asset ||
      !/^https:\/\/media\.licdn\.com\/dms\/image\/[^?]+\/profile-(?:displayphoto|framedphoto)/.test(
        asset.url,
      ) ||
      !/^image\/(jpeg|png|webp)$/.test(asset.contentType)
    )
      return
    const bytes = readPrivate(file)
    if (bytes.length && bytes.length <= 256000)
      return 'data:' + asset.contentType + ';base64,' + bytes.toString('base64')
  } catch {
    return
  }
}
const profile = z
  .string()
  .regex(/^https:\/\/(?:[a-z]+\.)?linkedin\.com\/in\/[\w%.-]+\/?(?:[?#].*)?$/i)
  .transform(
    (s) => 'https://www.linkedin.com/in/' + s.split('/')[4].split(/[?#]/)[0].toLowerCase() + '/',
  )
const portrait = z.string().nullish().transform(cachedPortrait).optional()
export const mutualProfiles = z.array(
  z.object({ id: profile, name: z.string().trim().min(1), photo: portrait }),
)
const results = z.object({
  account: profile,
  leads: z
    .array(
      z.object({
        id: profile,
        name: z.string().trim().min(1),
        role: z.string().trim().min(1),
        mutuals: z.number().int().nonnegative().nullable(),
        connection: z.enum(['connected', 'none', 'pending']),
        text: z.string().trim().min(1),
        reply: z.string().optional(),
        photo: portrait,
        mutualProfiles: mutualProfiles.optional(),
      }),
    )
    .max(8),
})
export async function discover(
  context: unknown,
  run: string,
  verify: () => Promise<void>,
  monitor = false,
) {
  return results.parse(
    await codexTurn({
      name: 'Job Applier · LinkedIn outreach review',
      root: jobApplierPaths().root,
      requestId: run,
      signal: new AbortController().signal,
      ready: async () => verify(),
      verifyBrowserTask: verify,
      prompt: `Read-only browser task. Use cua_repl on signed-in LinkedIn. Identify the signed-in member's own /in/ link. ${monitor ? 'Only refresh supplied sent contacts, including external investors and recruiters. Check pending notes in sent invitations, then messages for acceptances and replies. Preserve the original outbound text.' : 'Find 2–5 relevant current employees at this employer, prioritizing the named contact, hiring team, founders and product leadership. Use company people search or Sales Navigator.'} Verify identity, current employer, role and relationship. Also check previously sent notes for replies, including external contacts. Never withdraw invitations. No interactions that contact anyone, no invites or sends. Only report a reply if an inbound message clearly follows the supplied sent text in that exact conversation. An accepted invitation is not a reply. Write a different brief warm draft per lead, specific to their work, based only on supplied facts. No placeholders. For non-connections keep concise, at most ${invitationLimit} characters. Open the mutual connections link on each lead profile, including existing leads. Record the visible shared connections in mutualProfiles as an array of {"id":"https://www.linkedin.com/in/profile/","name":"full name","photo":"local asset path"}. Only use verified first-degree results from that exact mutual list, never recommendations. Keep the reported total in mutuals even if some profiles are hidden. Omit mutualProfiles if unavailable. For each missing portrait including mutuals, match the visible profile img src in the rendered HTML against the current tab pageAssets.list inventory. Use pageAssets.bundle with just that matched asset ID and return its local asset path as photo. Never open dialogs, invoke downloadMedia, navigate to the asset URL, or save screenshots. Skip if unavailable. Never return temporary CDN URLs. Close only tabs you created. Finish within four minutes. Return JSON {"account":"https://www.linkedin.com/in/your-profile/","leads":[{"id":"https://www.linkedin.com/in/their-profile/","name":"full name","role":"current title","mutuals":null,"connection":"none","text":"draft"}]}. connection is connected for first degree, pending for invitation sent, none otherwise. mutuals is number or null. Optional reply and photo strings. Data: ${JSON.stringify(context)}`,
    }),
  )
}
