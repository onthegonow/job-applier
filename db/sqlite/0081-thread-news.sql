-- What the main thread was told about the Needs-you list: one row for each item and thread. The
-- Mac app's own receipts stay apart, so a notification there never keeps the chat from hearing it.
-- No private text: the key is a kind and a hash.
CREATE TABLE job_applier_thread_news (
  thread TEXT NOT NULL,
  item_key TEXT NOT NULL,
  noted_ms INTEGER NOT NULL,
  -- When the thread was last told that there is news, and how often.
  offered_ms INTEGER,
  offers INTEGER NOT NULL DEFAULT 0,
  -- When the thread read the item itself. It is never offered again after that.
  heard_ms INTEGER,
  PRIMARY KEY (thread, item_key)
);
-- When the person opened the results of a finished search. Then it is no news any more.
ALTER TABLE job_applier_action_times ADD COLUMN seen_ms INTEGER;
