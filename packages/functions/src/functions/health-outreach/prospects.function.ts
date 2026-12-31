import { pikkuSessionlessFunc } from '#pikku/function'
import {
  addProspects,
  changeProspect,
  deleteProspect,
  readProspects,
} from '../../health-outreach/prospects.js'
import {
  AddHealthProspectsInput,
  AddHealthProspectsOutput,
  ChangeHealthProspectInput,
  HealthProspect,
  HealthProspectDeleted,
  HealthProspectKey,
  HealthProspects,
  ReadHealthProspectsInput,
} from '../../health-outreach/prospects.schemas.js'

export const readHealthProspects = pikkuSessionlessFunc({
  mcp: true,
  description:
    'Read the clinics of the Health tab of the tracker, or the one with this `domain`: what is known of each with its links, the `status` the person gave it, one of those a job has (`Applied` says that the person wrote to it), their notes and the message draft. They are no jobs, so they are not among those of readJobTracker. `known` names a tracked company that seems to be the same one, and says whether LinkedIn outreach has people there. Never write to a clinic: the person sends each message themselves.',
  auth: false,
  readonly: true,
  input: ReadHealthProspectsInput,
  output: HealthProspects,
  func: async ({ kysely }, { domain }) => ({ prospects: await readProspects(kysely, domain) }),
})

export const addHealthProspects = pikkuSessionlessFunc({
  mcp: true,
  description:
    'Add clinics to the Health tab of the tracker, or refresh what is known of those that are there, up to 500 at once. The website’s domain says which clinic it is. Use null or [] for what is not known: that leaves a known fact as it is. At most two people for each clinic. `draft` is optional and only fills a draft that is empty and that the person never wrote in. A new clinic starts as `New`, like a new job. The person’s status, “Do not contact”, notes and own draft always stay. `refused` lists the clinics that were not saved, each with the reason: correct and send only those again. Nothing is sent to a clinic.',
  auth: false,
  input: AddHealthProspectsInput,
  output: AddHealthProspectsOutput,
  func: async ({ kysely }, input) => addProspects(kysely, input),
})

export const changeHealthProspect = pikkuSessionlessFunc({
  description:
    'Save what the person decided or wrote about a clinic: its status, “Do not contact”, notes or draft. It records a message they sent themselves and sends nothing.',
  auth: false,
  input: ChangeHealthProspectInput,
  output: HealthProspect,
  func: async ({ kysely }, input) => changeProspect(kysely, input),
})

export const deleteHealthProspect = pikkuSessionlessFunc({
  description: 'Delete a clinic with the details of its people, the draft and the notes.',
  auth: false,
  input: HealthProspectKey,
  output: HealthProspectDeleted,
  func: async ({ kysely }, { domain }) => ({ deleted: await deleteProspect(kysely, domain) }),
})
