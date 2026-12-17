---
type: entity
title: Job requirements and form evidence
resource: func:readExtractionContext, func:applyReviewedExtraction, func:reviewJobRequirements, func:getJobRequirements, func:listSelectedApplications, func:getCatalogSyncStatus, func:startManualCatalogSync, func:planConnectorCatalogSync, func:confirmConnectorCatalogSync, func:listLocalSubmissionQuestions, func:editLocalSubmissionQuestion, func:captureLocalSubmissionForm, func:listLocalSubmissionForms, func:getLocalSubmissionForm, func:editLocalSubmissionAnswer, func:listLocalSubmissionAnswerHistory, func:listLocalApprovedAnswerEvidence, func:captureLocalSubmissionFormFromStdin
---

# Job requirements and form evidence

The operator selects jobs in the tracker. Requirements with equivalent meaning share a record, but every source job, sentence and version must remain traceable. A new threshold or stricter scope can change the meaning. SQLite holds the working copy. The last confirmed spreadsheet version distinguishes a new edit from a conflict. Codex plans cell updates against a fresh read and checks for intervening edits.

A redacted form snapshot preserves the question order and options. A question may recur in many forms. Its answer depends on the role and on the applicant's approval. Never treat a past consent or a variable answer as universal. Only verified professional statements approved for reuse belong in [documents](documents.md).
