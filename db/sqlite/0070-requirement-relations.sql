-- Which requirements of different postings are the same or overlap, as the assistant judged it. A
-- requirement is known by its text, so one that is worded anew is judged again. Each pair is kept
-- once, with the lower key first.
CREATE TABLE job_applier_requirement_relations (
  one TEXT NOT NULL,
  other TEXT NOT NULL,
  relation TEXT NOT NULL CHECK (relation IN ('same','overlapping')),
  -- What both ask for, when that is not all of it.
  part TEXT NOT NULL,
  reason TEXT NOT NULL,
  judged_ms INTEGER NOT NULL,
  PRIMARY KEY (one, other),
  CHECK (one < other)
);
-- What was compared, so that nothing is judged twice: every requirement on one side of a comparison
-- with every one on the other side. A compared pair without a relation is different.
CREATE TABLE job_applier_requirement_comparisons (
  -- The task that judged it.
  comparison_id TEXT NOT NULL,
  side TEXT NOT NULL CHECK (side IN ('job','earlier')),
  requirement TEXT NOT NULL,
  PRIMARY KEY (comparison_id, side, requirement)
);
CREATE INDEX job_applier_requirement_comparisons_requirement
  ON job_applier_requirement_comparisons (requirement);
