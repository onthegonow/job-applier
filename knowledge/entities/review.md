---
type: entity
title: Application review
resource: func:getSession, func:startApplicationReview, func:getJobApplierRun, func:decideApplicationReview, func:viewPreparedResume, func:prepareApplicationPacket, func:verifyApplicationPacket, func:reviewApplication, workflow:reviewApplication, func:inspectApplicationPreparation, func:checkLocalApplication, func:checkLocalLetter, func:recordLocalAttempt, func:confirmLocalReceipt
---

# Application review

The workspace belongs to one local operator. The loopback server rejects unrelated web origins. A workflow can retry a read or a deterministic preparation step and suspend while the operator checks the document. A changed checksum invalidates approval.

Submitting an application is an external side effect. A pending attempt blocks automatic retries until a person resolves its outcome. Only evidence of receipt counts as submitted. Outreach has its own authorization. See also [documents](documents.md).
