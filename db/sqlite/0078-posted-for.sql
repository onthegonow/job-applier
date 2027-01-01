-- Who a job is really with. The company on a posting can hire for itself or only post for somebody
-- else. The reading is kept with the words of the posting that say so: null was not read yet, and
-- '{}' found nothing that says so. `posted_for_source` names the saved posting that was read.
ALTER TABLE job_applier_jobs ADD COLUMN posted_for_json TEXT;
ALTER TABLE job_applier_jobs ADD COLUMN posted_for_source TEXT;
-- What the person says of it. It wins over every reading, and no reading changes it.
ALTER TABLE job_applier_jobs ADD COLUMN posted_for_choice_json TEXT;
