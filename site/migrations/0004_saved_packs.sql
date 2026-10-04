-- Free packs someone has added to their library from the site, to add to
-- their scenes from inside Hydracast. Bought packs are in purchases instead.
CREATE TABLE IF NOT EXISTS saved_packs (
  user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  pack_id TEXT NOT NULL REFERENCES packs (id) ON DELETE CASCADE,
  added_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, pack_id)
);
