---
type: entity
title: Application documents
resource: workflow:refreshLetterPdf, func:refreshLetterPdf, func:renderCompletedLetter, func:recoverLetterPdfs, workflow:generateReviewedDocument, func:readLetterOutline, func:changeLetterOutline, func:startDocumentGeneration, func:getDocumentGeneration, func:answerResumeQuestion, func:decideDocumentProposal, func:readResumePlan, func:generateReviewedDocument, func:generateDocument, func:reviewAndAmendDocument, func:editDocumentCitation, func:readDocumentAssessment, func:listPendingAssessments, func:finishDocumentAssessment, func:requestDocumentAssessment, func:buildResumeSnapshot, func:listOpportunities, func:getJobArchive, func:editCoverLetter, func:printCoverLetter, func:getComparison, func:saveComparison, func:getResume, func:saveResume
---

# Application documents

US main and EU main are independent. Selecting an opportunity reads its saved regional copy or falls back to main. Only the first changed save forks it. The editor labels copies by region and company, while the exact job ID and region identify their files. Application preparation preserves the regional filename. A save compares prior field text so two edits to separate fields can coexist. Exporting a PDF, updating published masters and editing a draft are separate decisions.

The PDF view of a résumé and the preview of a letter show the PDF that an export of the saved text would make. A preview writes no file and records nothing. After a change the last PDF stays in view, marked, until the new one is ready. A text that the printer refuses shows the printer’s reason.

A cover letter is evidence about the applicant. Estimated matches point back to the archived wording so reviewers can spot unsupported claims. A partial match never earns a full point. Annotations stay out of the PDF. See [evidence](evidence.md).

A save protects the current work. A separate explicit assessment request captures exactly what the reviewer should evaluate. Later edits must leave that evidence attributable to the reviewed revision.

## Citation scenarios

- Activate a requirement’s highlighter in either editor. The selected document shows a persistent instruction and a pen cursor. Select two separate passages. Both appear in the selected requirement’s detail view and remain associated with this job, document and requirement after a reload.
- Press Escape inside the document or elsewhere in the editor. Attribution stops. Remove a passage with its clear button without changing the document, other citations or the score.
- Choose Reanalyze. The pending Codex review prioritizes the selected passages that still occur in the current draft. Changed or deleted passages are flagged, excluded from review and remain removable. Draft edits and attribution never request a review.

## Completed cover letters

Checking the letter step queues a local PDF render. Further saves and accepted generations keep it current while checked. The worker ignores superseded revisions and verifies completion and form eligibility again before publication. Pikku resumes an interrupted render. A render that fails for good shows as failed until the next save or check. At launch, missing, damaged and outdated PDFs are rendered again, except a revision whose render already failed. A current PDF does not approve any source change or authorize an upload.

## Generating a résumé or letter

The user chooses a default outline or a job-specific copy. Generating freezes the regional evidence, posting, current priorities and instructions. The two durable steps are Generate and Review and amend. The independent reviewer returns an edited proposal, an eight-part critique and exact evidence for the amended letter in one call. Manual edits never trigger generation. Both document types share the same workflow. Résumé runs only propose edits. Accepting a suggestion writes one field. Rejecting leaves the saved text intact. From a conversation, decideDocumentProposal records one answer to the whole proposal through the same functions. Only letter generation fills the job copy. A résumé run and a letter run read the job's own copy as it is then, with the person's edits and added bullets, or the parent when there is no copy. A suggestion whose line was rewritten since is left out, and the page says how many. The page asks before new suggestions replace undecided ones, and before a new letter replaces a saved one. A newer revision or unsupported claim blocks the write.

A résumé run returns three things in one proposal: an overview, up to three questions and up to five edits. The reviewer judges how far the résumé shows each requirement before and after the edits. The saved assessment of the same text is where it starts, and changing that opinion needs a reason. Code turns the two judgements into High, Medium or Low and the order, from the requirement’s importance and rank and how far the edit moved it. A requirement that moved is credited to one edit. An edit that only words something better is polish and says so.

A question asks for a fact that no evidence gives. answerResumeQuestion saves the answer as a note: a fact is evidence for the next run, and a no is an exclusion that belongs to this job. After a no, neither the claim nor a question about that requirement comes back for this job. Answers start nothing. The person asks for new suggestions when they are done. Older proposals can hold a `placeholder` instead of questions, and still open.

The standalone build uses the Pikku SQLite workflow service. Interrupting the reviewer leaves the writer’s checkpoint intact. A recovery sweep can reclaim an expired step. A click while the run is active returns the original run ID. A changed document, outline, source or priority list prevents a late result from replacing current work.
