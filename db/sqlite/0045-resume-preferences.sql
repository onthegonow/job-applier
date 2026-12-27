-- What the person said about the look of their résumés. Null means they did not say, so both paper
-- sizes are made and no length is mentioned. A replaced résumé keeps these.
ALTER TABLE job_applier_main_resume ADD COLUMN paper TEXT CHECK (paper IN ('letter', 'a4', 'both'));
ALTER TABLE job_applier_main_resume ADD COLUMN max_pages INTEGER CHECK (max_pages BETWEEN 1 AND 10);
