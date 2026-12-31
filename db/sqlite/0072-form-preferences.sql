-- What the person decided once for every application form. No row means that nothing is agreed to.
CREATE TABLE job_applier_form_preferences (
  id INTEGER PRIMARY KEY NOT NULL CHECK (id = 1),
  -- Whether the person agrees to each employer's privacy and data storage terms.
  privacy_terms INTEGER NOT NULL CHECK (privacy_terms IN (0, 1)),
  updated_ms INTEGER NOT NULL
);
