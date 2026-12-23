---
type: entity
title: Job requirements and form evidence
resource: func:setRequirementPriority, func:getJobBoards, func:readJobTracker, func:setTrackerArchive, func:changeJobTracker, func:getBrowserRequest, func:readExtractionContext, func:applyReviewedExtraction, func:reviewJobRequirements, func:getJobRequirements, func:listSelectedApplications, func:getCatalogSyncStatus, func:startManualCatalogSync, func:planConnectorCatalogSync, func:confirmConnectorCatalogSync, func:listLocalSubmissionQuestions, func:editLocalSubmissionQuestion, func:captureLocalSubmissionForm, func:listLocalSubmissionForms, func:getLocalSubmissionForm, func:editLocalSubmissionAnswer, func:listLocalSubmissionAnswerHistory, func:listLocalApprovedAnswerEvidence, func:captureLocalSubmissionFormFromStdin
---

# Job requirements and form evidence

The operator selects jobs in the tracker. Requirements with equivalent meaning share a record, but every source job, sentence and version must remain traceable. A new threshold or stricter scope can change the meaning. SQLite is authoritative. The imported grids are a snapshot. The user can request a separate sharing copy. Versioned job records hold independent step completion and on-demand browser requests. A cover letter field adds a fourth required step alongside résumé, form and outreach.

Row selection is temporary. A star records priority. Archiving hides a job from active tracker views and preparation queues while preserving priority, progress, saved HTML and its ID in the full discovery query. Restoring shows the same job again.

A redacted form snapshot preserves the question order and options. A question may recur in many forms. Its answer depends on the role and on the applicant's approval. Never treat a past consent or a variable answer as universal. Only verified professional statements approved for reuse belong in [documents](documents.md).

Initial rank comes from the extraction order. The applicant can reorder priorities per job without changing required or preferred status. The editor matches citations and findings by content, independently of position.
