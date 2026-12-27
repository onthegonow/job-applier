-- One row for each Needs-you item the Mac app has decided about: it showed a notification, or it
-- stayed quiet because the window was in front. The row is written before anything is shown, so a
-- restart never notifies twice. No private text: the key is a kind and a hash.
CREATE TABLE job_applier_notify_receipts (
  item_key TEXT PRIMARY KEY NOT NULL,
  shown INTEGER NOT NULL CHECK (shown IN (0,1)),
  decided_ms INTEGER NOT NULL
);
