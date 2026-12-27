-- The person's main thread and its place in the feed of updates, in one row. It replaces
-- local/lead/binding.json, which the app reads once when it first starts with this table.
CREATE TABLE job_applier_main_thread (
  id INTEGER PRIMARY KEY NOT NULL CHECK (id = 1),
  -- Kept when no thread is chosen, so the next one goes on where the last one stopped.
  cursor TEXT NOT NULL,
  -- Both are null when no thread is chosen.
  assistant TEXT,
  thread TEXT,
  -- The ID of the thread's own scheduled check, once it has named one.
  automation TEXT,
  -- What wakes the thread when something waits: its plugin's hook, a message from the app, or
  -- only its scheduled check.
  wake TEXT CHECK (wake IN ('plugin','message','check')),
  -- Null for a thread chosen before this was kept.
  bound_ms INTEGER,
  polled_ms INTEGER,
  offered INTEGER,
  acknowledged INTEGER,
  -- The last update the app sent a message about, and when.
  woken_sequence INTEGER,
  woken_ms INTEGER
);
