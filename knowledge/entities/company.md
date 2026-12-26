---
type: entity
title: Companies and applications
resource: func:readCompanyProfile, func:indexApplicationRecords, func:readCompanyWebsite, func:saveCompanyResearch, func:startCompanyResearch, func:settleCompanyResearch, func:recoverCompanyResearch, func:researchCompany, workflow:researchCompany, func:reconcileApplications, workflow:reconcileApplications
---

# Companies and applications

## Scenarios

1. **Two jobs at one company.** Given two postings for the same employer, opening either shows the same company. Each job has its own ID, age at capture, compensation when disclosed, and application. Completing a step, saving an answer or changing status on one leaves the other unchanged.
2. **Trace extracted records.** Given a shared requirement or question, examine its occurrences. Each requirement points to the exact job and quotation. Each application field retains its job, form, position and observed label. Repeated reads preserve answers and never duplicate occurrences.
3. **New submission.** When the user records Applied or confirms a receipt, save progress first and start background research. A draft, a checked workflow step, a pending submit attempt or an unrelated edit does not start research. A second job at that company can refresh the shared facts.
4. **Read public sources.** Given an identified employer website, collect the name, a company overview of up to two sentences, industry, a one or two sentence product description, funding round or financing details with a clickable source, and estimated workforce when disclosed. Never send applicant data. Leave unsupported facts unknown and keep earlier verified facts.
5. **Recover interrupted work.** If the server stops between submission and research or a website fails temporarily, start the pending lookup at the next launch, retry a failing website, try once more an hour later and save the result once. A lookup that still fails shows as failed in the run history, never blocks another employer and waits for the next submission. An old result cannot replace a newer one. Recovery never resubmits an application.
6. **View a company in context.** From a company name in Tracker, the application or its field table, open the same profile above the current screen on the right. Drag the header across the midpoint to snap left or back right. Close with the upper-right X. Preserve the document, filters, progress and current job.
7. **Read the tracker from Jobs.** Once captured, the job supplies its title, original posting URL, source, compensation, age at capture and other listing details. The tracker joins these to the employer and current application. An unchanged import cannot overwrite edited job data. A refreshed posting preserves application progress.
8. **Return to the source.** Open a listing source or LinkedIn job ID from the tracker, form field table or saved posting. The original posting opens in a new tab. The saved HTML and current editor state remain unchanged.
