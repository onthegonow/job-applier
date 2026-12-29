-- The industry it is for, in the person's words.
ALTER TABLE job_applier_resumes ADD COLUMN industry TEXT NOT NULL DEFAULT '';
-- What the person looks for, in two lists that each have an order of their own. Each kind of role
-- has its titles, one for each level: [{"name":"","titles":[""]}]. Industries: [{"name":""}].
CREATE TABLE job_applier_search_targets (
  id INTEGER PRIMARY KEY NOT NULL CHECK (id = 1),
  roles_json TEXT NOT NULL,
  industries_json TEXT NOT NULL,
  -- 1 once the person put them in order. Until then the order says nothing about a job.
  ranked INTEGER NOT NULL DEFAULT 0 CHECK (ranked IN (0, 1)),
  version INTEGER NOT NULL,
  saved_ms INTEGER NOT NULL
);
-- Each saved role becomes a kind of role with that one title. The job search takes its roles from
-- here, so they are stored once.
INSERT INTO job_applier_search_targets (id, roles_json, industries_json, version, saved_ms)
SELECT 1,
  (SELECT json_group_array(json_object('name', value, 'titles', json_array(value)))
   FROM (SELECT value FROM json_each(roles_json) ORDER BY key)),
  '[]', 1, saved_ms
FROM job_applier_job_search;
ALTER TABLE job_applier_job_search DROP COLUMN roles_json;
-- The ideas from the résumé name titles for each kind of role now, and industries.
UPDATE job_applier_search_ideas SET data_json = json_set(data_json,
  '$.industries', json('[]'),
  '$.roles', json((
    SELECT json_group_array(json_object(
      'text', value ->> 'text',
      'reason', value ->> 'reason',
      'titles', json_array(json_object('title', value ->> 'text', 'fits', json('true')))))
    FROM (SELECT value FROM json_each(data_json, '$.roles') ORDER BY key))));
