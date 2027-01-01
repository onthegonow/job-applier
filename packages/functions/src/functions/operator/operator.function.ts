import type { JSONValue } from '@pikku/core/utils'
import { z } from 'zod'
import { Json } from '../../lib/json.js'
import { NotFoundError } from '#pikku/error'
import { pikkuSessionlessFunc } from '#pikku/function'
import { getMCPToolsMeta } from '#pikku/mcp'
import { getSchema } from '#pikku/utils'
import { clientRules } from '../../employers/posted-for.js'
import { JobId } from '../../schemas/applications/application-cli.schemas.js'
import { FeedView } from '../../job-applier/inbox.schemas.js'
import { checkFeed } from '../../job-applier/lead-feed.js'
import { contactOf, loadBoard } from '../../job-applier/outreach.js'
import { ActionItem, ThreadNews, WorkItem } from '../../job-applier/action-items.schemas.js'
import { hookTool } from '../../providers/adapters/plugin-files.js'
import { runsUnasked } from '../../providers/settings.js'
import { taskQueue } from '../../providers/task-queue.js'
import { TrackerActivity, TrackerRow } from '../../job-applier/tracker.schemas.js'

export const OpportunityInput = z.object({ jobId: JobId })
export const OpportunityView = z.object({
  /** The tracker's row, or null when no such opportunity is tracked. */
  job: TrackerRow.nullable(),
  /** Only where the company just posted the job for somebody else: who it is with, and what follows. */
  postedFor: z.string().optional(),
  activity: z.array(TrackerActivity),
  /** What waits for the person on this opportunity, and what is working on it. */
  items: z.array(ActionItem),
  working: z.array(WorkItem),
  /** The people to write to on LinkedIn: who they are, and where they work. */
  contacts: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      state: z.string(),
      title: z.string(),
      company: z.string().optional(),
      companyRelation: z.string().optional(),
      relationSource: z.string().optional(),
    }),
  ),
})
export const OperatorToolsInput = z.object({})
export const OperatorTools = z.object({
  tools: z.array(
    z.object({
      name: z.string(),
      description: z.string(),
      inputSchema: z.record(z.string(), Json),
    }),
  ),
})
export const OperatorCall = z.object({
  name: z.string().max(96),
  input: z.record(z.string(), Json).optional(),
})
export const OperatorAnswer = z.object({ result: Json })

/**
 * The tools that the person can let the assistant use without a question: each stays on this Mac and can
 * be undone or done again. Any other tool, also one that is new here, asks.
 */
const harmless = [
  'readOnboarding',
  'chooseAssistant',
  'findResumes',
  'saveMainResume',
  'readMainResume',
  'getResumeReading',
  'approveMainResume',
  'readResumeAgain',
  'saveResumePreferences',
  'listResumes',
  'setMainResume',
  'forkResume',
  'readResumeBranches',
  'createResumeBranch',
  'updateResume',
  'setResumeFolder',
  'previewResumeMerge',
  'mergeResumeUp',
  'importResumes',
  'exportResumePdfs',
  'exportLetterPdf',
  'suggestJobSearch',
  'saveJobSearch',
  'readSearchTargets',
  'saveSearchTargets',
  'readSearchPriorities',
  'saveSearchPriorities',
  'readTracks',
  'saveTrack',
  'removeTrack',
  'finishOnboarding',
  'setUpBrowser',
  'browseInBackground',
  'startJobSearch',
  'readJobSearchRun',
  'startRequirementExtraction',
  'readRequirementExtraction',
  'startRequirementComparison',
  'readRequirementComparison',
  'readRequirementLines',
  'readApprovedLine',
  'listResumeRules',
  'switchResumeRule',
  'readActionItems',
  'readThreadNews',
  'markResultsSeen',
  'readOpportunity',
  'addJob',
  'sayWhoHires',
  'readJobTracker',
  'setTrackerArchive',
  'getPause',
  'setPause',
  'readAgentUpdates',
  'listMailToSettle',
  'settleMail',
  'refreshIntervals',
  'readResumePlan',
  'readLetterOutline',
  'startDocumentGeneration',
  'getDocumentGeneration',
  'answerResumeQuestion',
  'decideDocumentProposal',
  'startApplicationReview',
  'getJobApplierRun',
  'listLocalSubmissionForms',
  'startAnswerFill',
  'readAnswerFill',
  'getLocalSubmissionForm',
  'editLocalSubmissionAnswer',
  'getInterviewReplies',
  'saveInterviewReplyDraft',
  'settleInterviewReplySend',
  'readInterviewPrep',
  'readInterviewScores',
  'startInterviewScoring',
  'listPeerStudies',
  'readPeerStudy',
  'startPeerStudy',
  'votePeerProfile',
  'decidePeerSuggestion',
  'placePeerSuggestions',
  'commentOnPeerExamples',
  'learnFromPeerPicks',
  'openPage',
]
/** Of these only the calls named here are. The others send, fill in a form or approve. */
const harmlessWhen: Record<string, (input: Record<string, unknown>) => boolean> = {
  decideInterviewReply: ({ approve }) => approve === false,
  decideApplicationReview: ({ approve }) => approve === false,
  // Agreeing for the person is their own to do. Reading it, or taking it back, is not.
  formPreferences: ({ agreeToPrivacyTerms }) => agreeToPrivacyTerms !== true,
  manageOutreach: ({ action }) =>
    ['read', 'find', 'edit', 'cancel', 'photo', 'wentOut', 'didNot'].some((a) => a === action),
  changeJobTracker: ({ request, confirmSubmission }) =>
    confirmSubmission === undefined &&
    (request === undefined || request === 'capture' || request === 'lead'),
}
const isHarmless = ({ name, input = {} }: z.infer<typeof OperatorCall>) =>
  harmless.includes(name) || (Object.hasOwn(harmlessWhen, name) && harmlessWhen[name](input))
/** The plugin's other tools that run without a question too. A step of a task depends on it. */
const around = [
  'list_tasks',
  'claim_task',
  'submit_result',
  'release_task',
  'read_main_thread',
  'bind_main_thread',
  'release_main_thread',
  'use_app',
  'list_app_tools',
]

/** The thread as the assistant itself reports it, never as the model writes it. */
const MainThread = z.string().max(100).optional()
export const PollInput = z.object({ thread: MainThread })
export const AcknowledgeInput = z.object({
  thread: MainThread,
  sequence: z.number().int().positive(),
})
/** The updates, with what the person should hear now when there is something. */
export const MainThreadUpdates = FeedView.extend({ news: ThreadNews.optional() })
export const Acknowledged = z.object({ acknowledged: z.number(), more: z.boolean() })

export const readOpportunity = pikkuSessionlessFunc({
  mcp: true,
  description:
    'Read one opportunity: its tracker row with progress and browser requests, what waits for the person on it, the work running for it, and its LinkedIn contacts. `postedFor` is there when its company only posted the job for somebody else: follow it in everything you write or answer about the job, also in a form. A contact can work at a company that belongs to the employer, which `companyRelation` says. They are a right contact for the job, and a message that names their own company is right as well.',
  auth: false,
  input: OpportunityInput,
  output: OpportunityView,
  func: async ({ kysely }, { jobId }, { rpc }) => {
    // The same two reads the tracker and the tray make, cut down to one opportunity.
    const [tracker, actions, board] = await Promise.all([
      rpc.invoke('readJobTracker', {}),
      rpc.invoke('readActionItems', {}),
      loadBoard(kysely, jobId),
    ])
    const ofJob = <T extends { jobId: string | null }>(rows: T[]) =>
      rows.filter((row) => row.jobId === jobId)
    const job = tracker.jobs.find(({ id }) => id === jobId) ?? null
    return {
      job,
      ...(job?.postedFor && { postedFor: clientRules(job.company, job.postedFor) }),
      activity: ofJob(tracker.activity ?? []),
      items: ofJob(actions.items),
      working: ofJob(actions.working),
      contacts: (board?.leads ?? []).map((l) => ({
        ...{ id: l.id, name: l.name, state: l.state },
        ...contactOf(l, job?.company ?? 'the employer'),
      })),
    }
  },
})

export const listOperatorTools = pikkuSessionlessFunc({
  description:
    'List the tools the main agent has: every function marked as an MCP tool, with its input schema.',
  auth: false,
  readonly: true,
  input: OperatorToolsInput,
  output: OperatorTools,
  // Read from what Pikku holds at run time. The generated manifest file is not there on a clean
  // checkout, so nothing here may import it.
  func: async () => ({
    tools: Object.entries(getMCPToolsMeta()).map(([name, { description, inputSchema }]) => ({
      name,
      description: description ?? '',
      inputSchema: ((inputSchema && getSchema(inputSchema)) || { type: 'object' }) as Record<
        string,
        JSONValue
      >,
    })),
  }),
})

/**
 * Why the tools are reached here and not at Pikku's own `/mcp` mount: that mount needs a transport
 * package this app does not ship, it would sit outside `localOperator`, and its runner replaces a
 * refusal's own words with the error class's general ones. So a tool is declared natively with
 * `mcp: true`, listed from Pikku's own tool metadata, and called through `rpc.invoke`, which
 * checks the input and refuses exactly as the page's route does. Pikku's build wants each name
 * written out, so a new tool is added here as well: the parity test fails until it is.
 */
export const callOperatorTool = pikkuSessionlessFunc({
  description:
    'Run one tool for the main agent: the function a page’s button calls, with its own checks.',
  auth: false,
  input: OperatorCall,
  output: OperatorAnswer,
  func: async (_services, { name, input = {} }, { rpc }) => {
    // Each function checks its own input, so nothing is known about it here.
    const data = input as never
    const tools = {
      readOnboarding: () => rpc.invoke('readOnboarding', data),
      chooseAssistant: () => rpc.invoke('chooseAssistant', data),
      findResumes: () => rpc.invoke('findResumes', data),
      saveMainResume: () => rpc.invoke('saveMainResume', data),
      readMainResume: () => rpc.invoke('readMainResume', data),
      getResumeReading: () => rpc.invoke('getResumeReading', data),
      approveMainResume: () => rpc.invoke('approveMainResume', data),
      readResumeAgain: () => rpc.invoke('readResumeAgain', data),
      saveResumePreferences: () => rpc.invoke('saveResumePreferences', data),
      listResumes: () => rpc.invoke('listResumes', data),
      setMainResume: () => rpc.invoke('setMainResume', data),
      forkResume: () => rpc.invoke('forkResume', data),
      readResumeBranches: () => rpc.invoke('readResumeBranches', data),
      createResumeBranch: () => rpc.invoke('createResumeBranch', data),
      updateResume: () => rpc.invoke('updateResume', data),
      setResumeFolder: () => rpc.invoke('setResumeFolder', data),
      previewResumeMerge: () => rpc.invoke('previewResumeMerge', data),
      mergeResumeUp: () => rpc.invoke('mergeResumeUp', data),
      importResumes: () => rpc.invoke('importResumes', data),
      exportResumePdfs: () => rpc.invoke('exportResumePdfs', data),
      exportLetterPdf: () => rpc.invoke('exportLetterPdf', data),
      suggestJobSearch: () => rpc.invoke('suggestJobSearch', data),
      saveJobSearch: () => rpc.invoke('saveJobSearch', data),
      readSearchTargets: () => rpc.invoke('readSearchTargets', data),
      saveSearchTargets: () => rpc.invoke('saveSearchTargets', data),
      readSearchPriorities: () => rpc.invoke('readSearchPriorities', data),
      saveSearchPriorities: () => rpc.invoke('saveSearchPriorities', data),
      readTracks: () => rpc.invoke('readTracks', data),
      saveTrack: () => rpc.invoke('saveTrack', data),
      removeTrack: () => rpc.invoke('removeTrack', data),
      finishOnboarding: () => rpc.invoke('finishOnboarding', data),
      setUpBrowser: () => rpc.invoke('setUpBrowser', data),
      browseInBackground: () => rpc.invoke('browseInBackground', data),
      startJobSearch: () => rpc.invoke('startJobSearch', data),
      readJobSearchRun: () => rpc.invoke('readJobSearchRun', data),
      startRequirementExtraction: () => rpc.invoke('startRequirementExtraction', data),
      readRequirementExtraction: () => rpc.invoke('readRequirementExtraction', data),
      startRequirementComparison: () => rpc.invoke('startRequirementComparison', data),
      readRequirementComparison: () => rpc.invoke('readRequirementComparison', data),
      readRequirementLines: () => rpc.invoke('readRequirementLines', data),
      readApprovedLine: () => rpc.invoke('readApprovedLine', data),
      listResumeRules: () => rpc.invoke('listResumeRules', data),
      switchResumeRule: () => rpc.invoke('switchResumeRule', data),
      recordSentNote: () => rpc.invoke('recordSentNote', data),
      readActionItems: () => rpc.invoke('readActionItems', data),
      readThreadNews: () => rpc.invoke('readThreadNews', data),
      markResultsSeen: () => rpc.invoke('markResultsSeen', data),
      readOpportunity: () => rpc.invoke('readOpportunity', data),
      addJob: () => rpc.invoke('addJob', data),
      sayWhoHires: () => rpc.invoke('sayWhoHires', data),
      readJobTracker: () => rpc.invoke('readJobTracker', data),
      changeJobTracker: () => rpc.invoke('changeJobTracker', data),
      setTrackerArchive: () => rpc.invoke('setTrackerArchive', data),
      getPause: () => rpc.invoke('getPause', data),
      setPause: () => rpc.invoke('setPause', data),
      readAgentUpdates: () => rpc.invoke('readAgentUpdates', data),
      listMailToSettle: () => rpc.invoke('listMailToSettle', data),
      refreshIntervals: () => rpc.invoke('refreshIntervals', data),
      settleMail: () => rpc.invoke('settleMail', data),
      manageOutreach: () => rpc.invoke('manageOutreach', data),
      readResumePlan: () => rpc.invoke('readResumePlan', data),
      readLetterOutline: () => rpc.invoke('readLetterOutline', data),
      startDocumentGeneration: () => rpc.invoke('startDocumentGeneration', data),
      getDocumentGeneration: () => rpc.invoke('getDocumentGeneration', data),
      answerResumeQuestion: () => rpc.invoke('answerResumeQuestion', data),
      decideDocumentProposal: () => rpc.invoke('decideDocumentProposal', data),
      startApplicationReview: () => rpc.invoke('startApplicationReview', data),
      getJobApplierRun: () => rpc.invoke('getJobApplierRun', data),
      decideApplicationReview: () => rpc.invoke('decideApplicationReview', data),
      listLocalSubmissionForms: () => rpc.invoke('listLocalSubmissionForms', data),
      formPreferences: () => rpc.invoke('formPreferences', data),
      goOnInBrowser: () => rpc.invoke('goOnInBrowser', data),
      startAnswerFill: () => rpc.invoke('startAnswerFill', data),
      readAnswerFill: () => rpc.invoke('readAnswerFill', data),
      getLocalSubmissionForm: () => rpc.invoke('getLocalSubmissionForm', data),
      editLocalSubmissionAnswer: () => rpc.invoke('editLocalSubmissionAnswer', data),
      getInterviewReplies: () => rpc.invoke('getInterviewReplies', data),
      saveInterviewReplyDraft: () => rpc.invoke('saveInterviewReplyDraft', data),
      decideInterviewReply: () => rpc.invoke('decideInterviewReply', data),
      settleInterviewReplySend: () => rpc.invoke('settleInterviewReplySend', data),
      readInterviewPrep: () => rpc.invoke('readInterviewPrep', data),
      readInterviewScores: () => rpc.invoke('readInterviewScores', data),
      startInterviewScoring: () => rpc.invoke('startInterviewScoring', data),
      listPeerStudies: () => rpc.invoke('listPeerStudies', data),
      readPeerStudy: () => rpc.invoke('readPeerStudy', data),
      startPeerStudy: () => rpc.invoke('startPeerStudy', data),
      votePeerProfile: () => rpc.invoke('votePeerProfile', data),
      decidePeerSuggestion: () => rpc.invoke('decidePeerSuggestion', data),
      placePeerSuggestions: () => rpc.invoke('placePeerSuggestions', data),
      deletePeerStudy: () => rpc.invoke('deletePeerStudy', data),
      commentOnPeerExamples: () => rpc.invoke('commentOnPeerExamples', data),
      learnFromPeerPicks: () => rpc.invoke('learnFromPeerPicks', data),
      readHealthProspects: () => rpc.invoke('readHealthProspects', data),
      addHealthProspects: () => rpc.invoke('addHealthProspects', data),
      startClinicSearch: () => rpc.invoke('startClinicSearch', data),
      readClinicSearch: () => rpc.invoke('readClinicSearch', data),
      openPage: () => rpc.invoke('openPage', data),
    }
    if (!Object.hasOwn(tools, name) || !Object.hasOwn(getMCPToolsMeta(), name))
      throw new NotFoundError('No such tool.')
    return { result: (await tools[name as keyof typeof tools]()) as JSONValue }
  },
})

export const QuestionInput = z.object({
  tool: z.string().max(200),
  input: z.record(z.string(), Json).optional(),
})
export const Question = z.object({ decision: z.enum(['allow', 'ask']).nullable() })
/** The plugin's hook asks this before each call of its tools. */
export const needsQuestion = pikkuSessionlessFunc({
  description:
    'Say whether the assistant has to ask the person before this call of the plugin. It never does the call.',
  auth: false,
  input: QuestionInput,
  output: Question,
  func: async ({ kysely }, { tool, input = {} }) => {
    const queue = taskQueue(kysely)
    await queue.hookAsked()
    const allow = { decision: runsUnasked() ? ('allow' as const) : null }
    const name = hookTool(tool)
    if (name === 'call_app_tool') {
      const { data } = OperatorCall.safeParse(input)
      return data && isHarmless(data) ? allow : { decision: 'ask' as const }
    }
    // The other steps lead to a form that is filled in or a message that is sent.
    const reads =
      name === 'task_step' && (await queue.onlyReads(z.string().catch('').parse(input.taskId)))
    return reads || around.some((each) => each === name) ? allow : { decision: null }
  },
})

export const pollMainThread = pikkuSessionlessFunc({
  description:
    'Give the chosen main thread its next updates. It starts, sends and settles nothing.',
  auth: false,
  input: PollInput,
  output: MainThreadUpdates,
  func: async ({ kysely }, { thread }, { rpc }) => {
    // This refuses any other thread, so only the main one gets the news.
    const updates = await checkFeed(kysely, { thread }, (input) =>
      rpc.invoke('readAgentUpdates', input),
    )
    const { news } = await rpc.invoke('readThreadNews', {})
    return MainThreadUpdates.parse({ ...updates, ...(news && { news }) })
  },
})

export const acknowledgeMainThread = pikkuSessionlessFunc({
  description: 'Record that the chosen main thread handled the last updates it was given.',
  auth: false,
  input: AcknowledgeInput,
  output: Acknowledged,
  func: async ({ kysely }, { thread, sequence: ack }, { rpc }) =>
    Acknowledged.parse(
      await checkFeed(kysely, { thread, ack }, (input) => rpc.invoke('readAgentUpdates', input)),
    ),
})
