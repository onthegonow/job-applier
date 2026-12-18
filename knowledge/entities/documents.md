---
type: entity
title: Application documents
resource: func:editDocumentCitation, func:readDocumentAssessment, func:listPendingAssessments, func:finishDocumentAssessment, func:requestDocumentAssessment, func:buildResumeSnapshot, func:listOpportunities, func:getJobArchive, func:editCoverLetter, func:printCoverLetter, func:getComparison, func:saveComparison, func:getResume, func:saveResume
---

# Application documents

US main and EU main are independent. Selecting an opportunity reads its saved regional copy or falls back to main. Only the first changed save forks it. The editor labels copies by region and company, while the exact job ID and region identify their files. Application preparation preserves the regional filename. A save compares prior field text so two edits to separate fields can coexist. Exporting a PDF, updating published masters and editing a draft are separate decisions.

A cover letter is evidence about the applicant. Estimated matches point back to the archived wording so reviewers can spot unsupported claims. A partial match never earns a full point. Annotations stay out of the PDF. See [evidence](evidence.md).

A save protects the current work. A separate explicit assessment request captures exactly what the reviewer should evaluate. Later edits must leave that evidence attributable to the reviewed revision.

## Citation scenarios

- Activate a requirement’s highlighter in either editor. The selected document shows a persistent instruction and a pen cursor. Select two separate passages. Both appear in the citation column and remain associated with this job, document and requirement after a reload.
- Press Escape inside the document or elsewhere in the editor. Attribution stops. Remove a passage with its clear button without changing the document, other citations or the score.
- Choose Reanalyze. The pending Codex review prioritizes the selected passages that still occur in the current draft. Changed or deleted passages are flagged, excluded from review and remain removable. Draft edits and attribution never request a review or change a PDF.
